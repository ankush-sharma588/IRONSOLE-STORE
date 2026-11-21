// Favorites functionality
function checkFavorites() {
    products.forEach(product => {
        if (localStorage.getItem(`favorite-${product.id}`) === 'true') {
            const heart = document.getElementById(`heart-${product.id}`);
            if (heart) {
                heart.classList.add('show');
            }
        }
    });
}