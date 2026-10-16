"""Worker-private, disk-backed DOM using the existing BeautifulSoup/lxml adapter.

Only storage changes: libxml2 recovery, encoding selection, attribute handling,
CSS selectors and the canonical document projection retain their existing rules.
Nodes are lazy BeautifulSoup-compatible views, so selectors still see the entire
chapter (including ancestors and future siblings), never isolated HTML chunks.
"""

from __future__ import annotations

import json
import weakref
from array import array
from collections import OrderedDict
from collections.abc import Iterator, Sequence
from typing import Any

from bs4 import BeautifulSoup, NavigableString, Tag
from bs4.builder import LXMLTreeBuilder
from bs4.element import Comment, Doctype, ProcessingInstruction
from bs4.exceptions import ParserRejectedMarkup

from app.services.content_providers.epub.scratch import EpubScratch


EPUB_DISK_DOM_THRESHOLD_BYTES = 1024 * 1024


def node_identity(node: Any) -> int:
    return node._node_id if isinstance(node, (_DiskTag, _DiskString)) else id(node)


def iter_tags(root: Tag, *, reverse: bool = False) -> Iterator[Tag]:
    if isinstance(root, _DiskTag):
        yield from root._dom.tags(root, reverse=reverse)
    elif reverse:
        yield from reversed(root.find_all(True))
    else:
        yield from (node for node in root.descendants if isinstance(node, Tag))


def dispose_dom(root: Tag) -> None:
    """Retire a parsed tree before another migration-era tree is allocated."""
    if isinstance(root, _DiskTag):
        dom = root._dom
        dom.child_indexes.clear()
        dom.cache.clear()
        dom.scratch.connection.close()
    else:
        root.decompose()


class _Dom:
    def __init__(self) -> None:
        self.scratch = EpubScratch()
        self.db = self.scratch.connection
        self.db.executescript("""
            CREATE TABLE nodes (
                id INTEGER PRIMARY KEY, parent INTEGER, kind TEXT NOT NULL,
                name TEXT NOT NULL, attrs TEXT NOT NULL, text TEXT NOT NULL
            );
            CREATE INDEX children ON nodes(parent, id);
        """)
        self.cache = weakref.WeakValueDictionary()
        self.child_indexes = OrderedDict()
        self.preorder_intact = True

    def child_ids(self, parent):
        # SoupSieve indexes .contents repeatedly (including :first-child and
        # :nth-child). SQL OFFSET on every access turns a wide chapter into a
        # quadratic scan. Cache compact integer indexes, not node objects.
        indexes = self.child_indexes.get(parent)
        if indexes is None:
            indexes = array(
                "Q",
                (
                    row[0]
                    for row in self.db.execute(
                        "SELECT id FROM nodes WHERE parent=? ORDER BY id", (parent,)
                    )
                ),
            )
            self.child_indexes[parent] = indexes
            if len(self.child_indexes) > 4:
                self.child_indexes.popitem(last=False)
        self.child_indexes.move_to_end(parent)
        return indexes

    def add(self, parent, kind, name="", attrs=None, text="") -> int:
        return self.db.execute(
            "INSERT INTO nodes(parent,kind,name,attrs,text) VALUES (?,?,?,?,?)",
            (parent, kind, name, json.dumps(attrs or {}, ensure_ascii=False), text),
        ).lastrowid

    def node(self, node_id, *, row=None):
        if node_id is None:
            return None
        cached = self.cache.get(node_id)
        if cached is not None:
            return cached
        if row is None:
            row = self.db.execute(
                "SELECT kind,name,attrs,text FROM nodes WHERE id=?", (node_id,)
            ).fetchone()
        if row is None:
            return None
        kind, name, attrs, text = row
        if kind == "tag":
            cls = _DiskSoup if name == "[document]" else _DiskTag
            node = cls(self, node_id, name, json.loads(attrs))
        else:
            cls = {"comment": _DiskComment, "doctype": _DiskDoctype, "pi": _DiskPI}.get(
                kind, _DiskString
            )
            node = cls(text, self, node_id)
        self.cache[node_id] = node
        return node

    def relative(self, node_id, *, sibling=0):
        row = self.db.execute(
            "SELECT parent FROM nodes WHERE id=?", (node_id,)
        ).fetchone()
        if row is None or row[0] is None:
            return None
        parent = row[0]
        if not sibling:
            return self.node(parent)
        operator, order = ("<", "DESC") if sibling < 0 else (">", "ASC")
        row = self.db.execute(
            f"SELECT id FROM nodes WHERE parent=? AND id{operator}? ORDER BY id {order} LIMIT 1",
            (parent, node_id),
        ).fetchone()
        return self.node(row[0]) if row else None

    def tags(self, root, *, reverse=False):
        if not self.preorder_intact:
            nodes = reversed(list(root.descendants)) if reverse else root.descendants
            yield from (node for node in nodes if isinstance(node, Tag))
            return
        yield from self.descendants(root, tags_only=True, reverse=reverse)

    def descendants(self, root, *, tags_only=False, reverse=False):
        # Node IDs are source/preorder ordinals. Compaction only removes spans
        # and reparents their children without changing source order.
        # CSS frequently visits individual subtrees. Bound the preorder range
        # at the first following sibling (or ancestor's following sibling),
        # rather than rescanning the entire remaining chapter for every tag.
        following = None
        current = root
        while current is not None:
            following = current.next_sibling
            if following is not None:
                break
            current = current.parent
        order = "DESC" if reverse else "ASC"
        upper = " AND id<?" if following is not None else ""
        parameters = (
            (root._node_id, following._node_id)
            if following is not None
            else (root._node_id,)
        )
        kind_filter = " AND kind='tag'" if tags_only else ""
        for row in self.db.execute(
            f"SELECT id,kind,name,attrs,text FROM nodes WHERE id>?{upper}{kind_filter} ORDER BY id {order}",
            parameters,
        ):
            yield self.node(row[0], row=row[1:])


class _Relations:
    @property
    def parent(self):
        return self._dom.relative(self._node_id)

    @property
    def previous_sibling(self):
        return self._dom.relative(self._node_id, sibling=-1)

    @property
    def next_sibling(self):
        return self._dom.relative(self._node_id, sibling=1)

    @property
    def next_element(self):
        if isinstance(self, _DiskTag) and len(self.contents):
            return self.contents[0]
        current = self
        while current is not None:
            sibling = current.next_sibling
            if sibling is not None:
                return sibling
            current = current.parent
        return None

    @property
    def previous_element(self):
        sibling = self.previous_sibling
        if sibling is None:
            return self.parent
        while isinstance(sibling, _DiskTag) and len(sibling.contents):
            sibling = sibling.contents[-1]
        return sibling


class _Children(Sequence):
    def __init__(self, tag):
        self.tag = tag

    def __len__(self):
        return len(self.tag._dom.child_ids(self.tag._node_id))

    def __iter__(self):
        for row in self.tag._dom.db.execute(
            "SELECT id,kind,name,attrs,text FROM nodes WHERE parent=? ORDER BY id",
            (self.tag._node_id,),
        ):
            yield self.tag._dom.node(row[0], row=row[1:])

    def __getitem__(self, index):
        if isinstance(index, slice):
            return [self[i] for i in range(*index.indices(len(self)))]
        return self.tag._dom.node(self.tag._dom.child_ids(self.tag._node_id)[index])


class _DiskTag(_Relations, Tag):
    known_xml = False
    namespace = None
    prefix = None
    _namespaces = {"xml": "http://www.w3.org/XML/1998/namespace"}
    interesting_string_types = (NavigableString,)
    hidden = False

    def __init__(self, dom, node_id, name, attrs):
        # Do not call Tag.__init__: its redundant in-memory relationship graph
        # is exactly what this adapter avoids retaining for oversized chapters.
        self._dom, self._node_id = dom, node_id
        self.name, self.attrs = name, attrs

    @property
    def contents(self):
        return _Children(self)

    @property
    def children(self):
        return iter(self.contents)

    @property
    def descendants(self):
        if self._dom.preorder_intact:
            yield from self._dom.descendants(self)
            return
        for child in self.children:
            yield child
            if isinstance(child, Tag):
                yield from child.descendants

    def _all_strings(self, strip=False, types=()):
        for node in self.descendants:
            if type(node) is not _DiskString:
                continue
            text = str(node).strip() if strip else str(node)
            if text or not strip:
                yield text

    def unwrap(self):
        parent = self.parent
        if parent is None:
            raise ValueError("cannot unwrap detached DOM node")
        self._dom.db.execute(
            "UPDATE nodes SET parent=? WHERE parent=?", (parent._node_id, self._node_id)
        )
        self._dom.db.execute("DELETE FROM nodes WHERE id=?", (self._node_id,))
        self._dom.child_indexes.clear()
        return self

    def clear(self, decompose=False):
        self._dom.db.execute(
            "WITH RECURSIVE subtree(id) AS (SELECT id FROM nodes WHERE parent=? UNION ALL SELECT n.id FROM nodes n JOIN subtree s ON n.parent=s.id) DELETE FROM nodes WHERE id IN subtree",
            (self._node_id,),
        )
        self._dom.child_indexes.clear()
        # Preserve live ancestor identities used by parser/CSS root comparisons.
        for node_id in list(self._dom.cache):
            if (
                self._dom.db.execute(
                    "SELECT 1 FROM nodes WHERE id=?", (node_id,)
                ).fetchone()
                is None
            ):
                self._dom.cache.pop(node_id, None)

    def append(self, value):
        if not isinstance(value, str):
            raise TypeError("disk DOM append supports text only")
        self._dom.child_indexes.clear()
        # Appending after parse can break source/preorder IDs. Such mutations
        # retain the relationship walk rather than using the read-only fast scan.
        self._dom.preorder_intact = False
        return self._dom.node(self._dom.add(self._node_id, "text", text=value))

    def smooth(self):
        self._smooth_children(self)
        for tag in iter_tags(self):
            self._smooth_children(tag)

    @staticmethod
    def _smooth_children(tag):
        previous = None
        for child in tag.children:
            if type(previous) is _DiskString and type(child) is _DiskString:
                text = str(previous) + str(child)
                tag._dom.db.execute(
                    "UPDATE nodes SET text=? WHERE id=?", (text, previous._node_id)
                )
                tag._dom.db.execute("DELETE FROM nodes WHERE id=?", (child._node_id,))
                tag._dom.child_indexes.clear()
                tag._dom.cache.pop(previous._node_id, None)
                previous = tag._dom.node(previous._node_id)
            else:
                previous = child


class _DiskSoup(_DiskTag, BeautifulSoup):
    # SoupSieve distinguishes document objects from ordinary tags when resolving
    # :root/:scope, language inheritance, and top-level sibling relationships.
    pass


class _DiskString(_Relations, NavigableString):
    def __new__(cls, text, dom, node_id):
        value = str.__new__(cls, text)
        value._dom, value._node_id = dom, node_id
        return value


class _DiskComment(_DiskString, Comment):
    pass


class _DiskDoctype(_DiskString, Doctype):
    pass


class _DiskPI(_DiskString, ProcessingInstruction):
    pass


class _SoupTarget:
    """The same callbacks consumed by BeautifulSoup's pinned lxml builder."""

    def __init__(self, builder, encoding):
        self.builder = builder
        self.original_encoding = encoding
        self._namespaces = {}
        self.dom = _Dom()
        self.root_id = self.dom.add(None, "tag", "[document]")
        self.stack = [(self.root_id, "[document]")]
        self.data = []

    def handle_data(self, data):
        self.data.append(data)

    def endData(self, containerClass=NavigableString):
        if not self.data:
            return
        text = "".join(self.data)
        self.data.clear()
        if not any(
            name in {"pre", "textarea"} for _, name in self.stack
        ) and not text.strip(" \t\n\r\f"):
            text = "\n" if "\n" in text else " "
        kind = {
            Comment: "comment",
            Doctype: "doctype",
            ProcessingInstruction: "pi",
        }.get(containerClass, "text")
        self.dom.add(self.stack[-1][0], kind, text=text)

    def handle_starttag(self, name, namespace, prefix, attrs, **kwargs):
        self.endData()
        attrs = self.builder._replace_cdata_list_attribute_values(name, dict(attrs))
        node_id = self.dom.add(self.stack[-1][0], "tag", name, attrs)
        self.stack.append((node_id, name))

    def handle_endtag(self, name, prefix=None):
        self.endData()
        while len(self.stack) > 1:
            _, current = self.stack.pop()
            if current == name:
                break


def parse_disk_dom(content: bytes, *, from_encoding: str | None = None) -> Tag:
    builder = LXMLTreeBuilder()
    last_error = None
    for markup, encoding, _, _ in builder.prepare_markup(
        content, user_specified_encoding=from_encoding
    ):
        target = _SoupTarget(builder, encoding)
        builder.initialize_soup(target)
        try:
            builder.feed(markup)
            target.endData()
            return target.dom.node(target.root_id)
        except ParserRejectedMarkup as exc:
            last_error = exc
        finally:
            builder.soup = None
    raise last_error or ValueError("cannot decode XHTML")
