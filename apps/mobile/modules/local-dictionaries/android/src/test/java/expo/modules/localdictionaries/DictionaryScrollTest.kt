package expo.modules.localdictionaries

import org.junit.Assert.assertEquals
import org.junit.Test

class DictionaryScrollTest {
  @Test fun forwardCrossesFromExplanationIntoEntryWithoutLosingDistance() {
    assertEquals(DictionaryScrollPosition(200, 60), dictionaryScrollPosition(80, 180, 200, 0, 500))
    assertEquals(DictionaryScrollPosition(200, 140), dictionaryScrollPosition(80, 200, 200, 60, 500))
  }

  @Test fun reverseReturnsThroughEntryBeforeRevealingExplanation() {
    assertEquals(DictionaryScrollPosition(200, 20), dictionaryScrollPosition(-40, 200, 200, 60, 500))
    assertEquals(DictionaryScrollPosition(180, 0), dictionaryScrollPosition(-80, 200, 200, 60, 500))
  }

  @Test fun shortEntryStillLetsExplanationScrollBothWays() {
    assertEquals(DictionaryScrollPosition(200, 0), dictionaryScrollPosition(300, 0, 200, 0, 0))
    assertEquals(DictionaryScrollPosition(0, 0), dictionaryScrollPosition(-300, 200, 200, 0, 0))
  }

  @Test fun flingAndResizedViewportStayWithinCurrentRanges() {
    assertEquals(DictionaryScrollPosition(200, 500), dictionaryScrollPosition(Int.MAX_VALUE, 30, 200, 0, 500))
    assertEquals(DictionaryScrollPosition(0, 0), dictionaryScrollPosition(Int.MIN_VALUE, 200, 200, 500, 500))
    assertEquals(DictionaryScrollPosition(100, 50), dictionaryScrollPosition(0, 200, 100, 500, 50))
  }
}
