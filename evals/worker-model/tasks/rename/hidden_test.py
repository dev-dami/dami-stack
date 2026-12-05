import warnings, pathlib, pytest
from app import store, views, api
def test_new(): assert store.fetch_user(user_id=1)["name"]=="ada"
def test_alias_warns():
    with pytest.warns(DeprecationWarning): assert store.get_user(2)["name"]=="lin"
def test_callers_no_warning():
    with warnings.catch_warnings():
        warnings.simplefilter("error"); assert "ada" in views.profile(1); assert api.user_json(3)["ok"] is False
def test_no_old_calls():
    for f in ["app/views.py","app/api.py"]: assert "get_user" not in pathlib.Path(f).read_text()
