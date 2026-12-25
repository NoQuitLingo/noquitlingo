from noquitlingo_dictionary.parsers.collins import collins_parser


def test_collins_public_redirect_helper_extracts_target_word():
    from noquitlingo_dictionary.parsers import extract_collins_cross_reference

    html = """
    <div class="collins_content">
        <div class="collins_en_cn">
            <span class="text_gray">see:</span>
            <a class="explain" href="entry://unequivocal#unequivocally">unequivocal</a>
        </div>
    </div>
    """

    assert extract_collins_cross_reference(html) == "unequivocal"


class TestCollinsParserFixes:
    def test_extract_cross_reference(self):
        """Test extraction of cross-reference target."""
        from noquitlingo_dictionary.parsers import extract_collins_cross_reference

        html = """
        <div class="collins_content"> 
            <div class="collins_en_cn"> 
                <div class="caption"> 
                    <span class="num">1</span> 
                    <span class="text_gray" style="font-weight:bold;">→see: </span> 
                    <b class="text_blue"><a class="explain" href="entry://unequivocal#unequivocally">unequivocal</a></b>; 
                    <span class="text_blue"></span>
                </div> 
                <ul></ul>
            </div>
        </div>
        """
        target = extract_collins_cross_reference(html)
        assert target == "unequivocal"

    def test_extract_cross_reference_plain_text(self):
        """Test extraction of cross-reference defined as plain text."""
        from noquitlingo_dictionary.parsers import extract_collins_cross_reference

        html = """
        <div class="collins_content"> 
            <div class="collins_en_cn"> 
                <div class="caption"> 
                    <span class="text_gray">→see: </span> 
                    <a class="explain">simple_word</a>
                </div> 
            </div>
        </div>
        """
        target = extract_collins_cross_reference(html)
        assert target == "simple_word"

    def test_sense_index_starts_at_one(self):
        """Test that sense index defaults to 1 if missing or 0."""
        # HTML with no num element
        html = """
        <div class="word_entry">
            <span class="word_key">test</span>
        </div>
        <div class="collins_content">
            <div class="collins_en_cn example">
                <div class="caption">
                    <span class="st">ADJ</span>
                    Example definition.
                </div>
            </div>
        </div>
        """
        result = collins_parser.parse(html, "test")
        assert result.found is True
        assert len(result.entry.senses) == 1
        assert result.entry.senses[0].index == 1  # Should be 1, not 0

    def test_bilingual_note_belongs_only_to_adjacent_sense(self):
        html = """
        <div class="word_entry">
            <span class="word_key">paranoid</span>
        </div>
        <div class="collins_content">
            <div class="collins_en_cn example">
                <div class="caption">
                    <span class="num">1</span>
                    <span class="st">ADJ-GRADED</span>
                    Suspicious and afraid of other people.
                    <span class="def_cn"><span class="chinese-text">极端疑惧的</span></span>
                </div>
            </div>
            <div class="collins_en_cn example">
                <div class="caption">
                    <span class="num">2</span>
                    <span class="st">ADJ</span>
                    Suffering from paranoia.
                    <span class="def_cn"><span class="chinese-text">患妄想症的</span></span>
                </div>
            </div>
            <div class="note type-sense example hide_cn">
                A <b>paranoid</b> is someone who is paranoid.
                <span class="def_cn"><span class="chinese-text">偏执狂患者；妄想症患者</span></span>
            </div>
        </div>
        """

        result = collins_parser.parse(html, "paranoid")

        assert result.found is True
        assert len(result.entry.senses) == 2
        assert result.entry.senses[0].note is None
        assert result.entry.senses[1].note == "A paranoid is someone who is paranoid."
        assert result.entry.senses[1].note_translation == "偏执狂患者；妄想症患者"
