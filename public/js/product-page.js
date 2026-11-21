// Product Page Functionality
document.addEventListener('DOMContentLoaded', function() {
    const addToCartBtn = document.getElementById('add-to-cart-btn');
    const addToFavoriteBtn = document.getElementById('add-to-favorite-btn');
    const favoriteHeart = document.getElementById('favorite-heart');
    const sizeSelect = document.getElementById('product-size');
    const colorSelect = document.getElementById('product-color');
    const cartBtn = document.querySelector('.cart-btn');
    
    // Cart button navigation
    if (cartBtn) {
        cartBtn.addEventListener('click', function() {
            window.location.href = '../cart.html';
        });
    }
    
    if (addToCartBtn) {
        addToCartBtn.addEventListener('click', function() {
            const productId = this.dataset.productId;
            const selectedSize = sizeSelect.value;
            const selectedColor = colorSelect.value;
            
            // Find product data
            const product = products.find(p => p.id === productId);
            
            if (product) {
                addToCart(productId, selectedSize, selectedColor);
                
                // Show success message
                this.innerHTML = '<i class="fas fa-check"></i> Added to Cart';
                this.style.background = '#28a745';
                
                setTimeout(() => {
                    this.innerHTML = '<i class="fas fa-shopping-cart"></i> Add to Cart';
                    this.style.background = '';
                }, 2000);
            }
        });
    }
    
    if (addToFavoriteBtn && favoriteHeart) {
        // Check if already favorited and update button
        if (localStorage.getItem('favorite-1') === 'true') {
            favoriteHeart.classList.add('show');
            addToFavoriteBtn.innerHTML = '<i class="fas fa-heart-broken"></i> Remove from favorite';
            addToFavoriteBtn.classList.add('favorited');
        }
        
        addToFavoriteBtn.addEventListener('click', function() {
            const isFavorited = localStorage.getItem('favorite-1') === 'true';
            
            if (isFavorited) {
                // Remove from favorites
                favoriteHeart.classList.remove('show');
                localStorage.removeItem('favorite-1');
                this.innerHTML = '<i class="fas fa-heart"></i> Add to favorite';
                this.classList.remove('favorited');
            } else {
                // Add to favorites
                favoriteHeart.classList.add('show');
                localStorage.setItem('favorite-1', 'true');
                this.innerHTML = '<i class="fas fa-heart-broken"></i> Remove from favorite';
                this.classList.add('favorited');
            }
        });
    }
});