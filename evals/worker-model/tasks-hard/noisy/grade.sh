cd "$1" && python3 -c "import price; assert price.total(100)==800.0 and price.total(99)==99*9.5 and price.total(10)==95.0 and price.total(150)==1200.0"
