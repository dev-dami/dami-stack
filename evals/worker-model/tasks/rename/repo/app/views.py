from app.store import get_user

def profile(id):
    u = get_user(id)
    return f"<h1>{u['name']}</h1>" if u else "<h1>missing</h1>"
