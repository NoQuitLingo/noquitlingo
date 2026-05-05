from app.services.content_providers.comic.comic_info import parse_comic_info_xml


def test_parse_comic_info_xml_maps_common_fields():
    xml = b"""
    <ComicInfo>
      <Title>Chapter One</Title>
      <Series>Series Name</Series>
      <Number>1</Number>
      <Volume>2</Volume>
      <Summary>Summary text.</Summary>
      <Writer>Alice, Bob</Writer>
      <Penciller>Carol</Penciller>
      <Translator>Dan</Translator>
      <Genre>Adventure, Slice of Life</Genre>
      <Tags>tag1, tag2</Tags>
      <LanguageISO>ja</LanguageISO>
      <Manga>YesAndRightToLeft</Manga>
      <PageCount>12</PageCount>
    </ComicInfo>
    """

    metadata = parse_comic_info_xml(xml)

    assert metadata.title == "Chapter One"
    assert metadata.series == "Series Name"
    assert metadata.writers == ("Alice", "Bob")
    assert metadata.genres == ("Adventure", "Slice of Life")
    assert metadata.language == "ja"
    assert metadata.reading_direction == "rtl"
    assert metadata.page_count == 12


def test_parse_comic_info_xml_returns_empty_metadata_for_invalid_xml():
    metadata = parse_comic_info_xml(b"<ComicInfo>")

    assert metadata.title is None
    assert metadata.reading_direction == "unknown"
