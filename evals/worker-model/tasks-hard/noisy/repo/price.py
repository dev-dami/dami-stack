UNIT = 10.0

def discount(qty):
    """Bulk discount: 5% from 10 units, 20% from 100 units."""
    if qty > 100:
        return 0.20
    if qty >= 10:
        return 0.05
    return 0.0

def total(qty):
    return qty * UNIT * (1 - discount(qty))
