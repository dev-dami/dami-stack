import pytest
from dur import parse_duration as p
def test_basic():
    assert p("45s")==45 and p("90m")==5400 and p("2d")==172800 and p("1h30m")==5400
def test_space(): assert p("1h 5m 3s")==3903
@pytest.mark.parametrize("bad",["","5","3x","1h1h","h","1.5h","  "])
def test_bad(bad):
    with pytest.raises(ValueError): p(bad)
