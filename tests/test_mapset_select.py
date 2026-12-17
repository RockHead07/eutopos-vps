import pytest

from server.mapset_select import (
    Answer,
    Choice,
    FloorChoice,
    choose,
    choose_on_floor,
    floor_shortlist,
    shortlist,
)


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


def ans(area, n, pos=(0, 0, 0)):
    return Answer(area, n >= 50, n, pos if n >= 50 else None)


def test_floor_shortlist_puts_allowed_first():
    scores = [("x", 0.9), ("a", 0.2), ("y", 0.8), ("b", 0.5), ("z", 0.1)]
    assert floor_shortlist(scores, {"a", "b"}, None, compare=False) == ["b", "a"]
    assert floor_shortlist(scores, {"a", "b"}, None, compare=True) == ["b", "a", "x", "y"]


def test_floor_shortlist_keeps_hint_and_limit():
    scores = [(str(i), 1 - i / 10) for i in range(6)]
    assert floor_shortlist(scores, set("01234"), "4", compare=True) == ["0", "1", "2", "4"]


def test_other_floor_never_answers():
    choice = choose_on_floor([ans("up", 180, (0, 0, 4)), ans("a", 100)], {"a"})
    assert choice == FloorChoice(1, None, None)


def test_other_floor_blocks_exactly_at_double():
    assert choose_on_floor([ans("a", 100), ans("up", 199, (0, 0, 4))], {"a"}).reason is None
    assert choose_on_floor([ans("a", 100), ans("up", 200, (0, 0, 4))], {"a"}) == FloorChoice(
        0, "other_floor", 1
    )
    assert choose_on_floor([ans("a", 10), ans("up", 60, (0, 0, 4))], {"a"}) == FloorChoice(
        0, "other_floor", 1
    )


def test_same_floor_rules_stay():
    two = [ans("a", 99), ans("b", 50, (9, 0, 0)), ans("up", 60, (0, 0, 4))]
    assert choose_on_floor(two, {"a", "b"}) == FloorChoice(0, "ambiguous_member", None)
    assert choose_on_floor([ans("a", 42), ans("up", 49)], {"a"}) == FloorChoice(
        0, "low_inliers", None
    )
