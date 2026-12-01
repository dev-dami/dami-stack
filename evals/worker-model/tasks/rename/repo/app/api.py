from app import store

def user_json(id):
    u = store.get_user(id)
    return {"ok": u is not None, "user": u}
