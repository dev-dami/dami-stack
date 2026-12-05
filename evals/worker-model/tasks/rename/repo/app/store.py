_USERS = {1: {"name": "ada"}, 2: {"name": "lin"}}

def get_user(id):
    return _USERS.get(id)
