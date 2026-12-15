import pytest

from server.mapset_select import Answer, Choice, choose, shortlist


def winner(n):
    return Answer("a", True, n, (0, 0, 0))


def test_most_inliers_wins_even_when_listed_last():
    assert choose([Answer("a", True, 92, (5, 0, 0)), Answer("b", True, 400, (0, 0, 0))]) == Choice(
        1, None
    )


def test_disagreeing_rival_needs_double_inliers():
    rival = Answer("b", True, 50, (5, 0, 0))
    assert choose([winner(100), rival]) == Choice(0, None)
    assert choose([winner(99), rival]) == Choice(0, "ambiguous_member")


def test_agreeing_rival_never_blocks():
    near = Answer("b", True, 55, (1, 0, 0))
    assert choose([winner(60), near]) == Choice(0, None)
    assert choose([winner(60), near, Answer("c", True, 54, (1.01, 0, 0))]) == Choice(
        0, "ambiguous_member"
    )


def test_height_difference_counts_as_disagreement():
    assert choose([winner(100), Answer("b", True, 80, (0, 0, 4))]) == Choice(0, "ambiguous_member")


def test_failed_rival_is_ignored():
    assert choose([winner(60), Answer("b", False, 49, (5, 0, 0))]) == Choice(0, None)


def test_all_failed_reports_best():
    assert choose([Answer("a", False, 12, None), Answer("b", False, 30, None)]) == Choice(
        1, "low_inliers"
    )


def test_shortlist_keeps_hint_and_ignores_unknown_hint():
    scores = [("e", 0.5), ("b", 0.8), ("c", 0.7), ("d", 0.6), ("a", 0.9)]
    assert shortlist(scores, "e") == list("abce")
    assert shortlist(scores, "gone") == list("abcd")


def test_empty_and_tied_answers():
    with pytest.raises(ValueError):
        choose([])
    assert choose([winner(60), Answer("b", True, 60, (0, 0, 0))]) == Choice(0, None)
