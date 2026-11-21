// Main application initialization
document.addEventListener('DOMContentLoaded', function() {
    initializeNavigation();
    loadFeaturedProducts();
    updateCartCount();
    initializeModal();
    initializeSmoothScrolling();
    initializeNewsletterSubscription();
    initializeSearch();
    initializeCategoryFilters();
    initializeViewAllButton();
    initializeKeyboardNavigation();
    initializeAnimations();
    
    // Fallback cart button functionality
    const cartBtn = document.querySelector('.cart-btn');
    if (cartBtn) {
        cartBtn.addEventListener('click', function() {
            window.location.href = 'cart.html';
        });
    }
    
    console.log('Iron Sole website loaded successfully! 🔥👟');
});