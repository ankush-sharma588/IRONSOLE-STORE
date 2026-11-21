// Utility functions and animations
function isValidEmail(email) {
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    return emailRegex.test(email);
}

function initializeNewsletterSubscription() {
    document.querySelectorAll('.newsletter-input, .footer-input').forEach(input => {
        const form = input.closest('.newsletter-form, .footer-newsletter');
        const button = form.querySelector('.btn');
        
        button.addEventListener('click', function(e) {
            e.preventDefault();
            const email = input.value.trim();
            
            if (!email) {
                alert('Please enter your email address');
                return;
            }
            
            if (!isValidEmail(email)) {
                alert('Please enter a valid email address');
                return;
            }
            
            alert('Thank you for subscribing to Iron Sole updates!');
            input.value = '';
        });
    });
}

function initializeSearch() {
    document.querySelector('.search-btn').addEventListener('click', function() {
        const searchTerm = prompt('Search for products:');
        if (searchTerm) {
            searchProducts(searchTerm);
        }
    });
}

function initializeCategoryFilters() {
    document.querySelectorAll('[data-category]').forEach(link => {
        link.addEventListener('click', function(e) {
            e.preventDefault();
            const category = this.dataset.category;
            filterByCategory(category);
        });
    });
}

function initializeViewAllButton() {
    document.querySelector('.view-all-btn').addEventListener('click', function() {
        loadFeaturedProducts();
    });
}

function initializeKeyboardNavigation() {
    document.addEventListener('keydown', function(e) {
        if (e.key === 'Escape' && document.getElementById('product-modal').style.display === 'block') {
            closeModal();
        }
    });
}

function initializeAnimations() {
    const style = document.createElement('style');
    style.textContent = `
        @keyframes slideInRight {
            from { transform: translateX(100%); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
        }
        
        @keyframes slideOutRight {
            from { transform: translateX(0); opacity: 1; }
            to { transform: translateX(100%); opacity: 0; }
        }
    `;
    document.head.appendChild(style);

    // Keep product cards visible immediately. A delayed intersection animation on
    // catalogue cards can make the store look empty on slower devices or browsers.
    const animateElements = document.querySelectorAll('.feature-card');
    if (!animateElements.length || !('IntersectionObserver' in window)) return;

    const observerOptions = {
        threshold: 0.1,
        rootMargin: '0px 0px -50px 0px'
    };

    const observer = new IntersectionObserver(function(entries) {
        entries.forEach(entry => {
            if (entry.isIntersecting) {
                entry.target.style.animation = 'fadeInUp 0.6s ease-out forwards';
                observer.unobserve(entry.target);
            }
        });
    }, observerOptions);

    animateElements.forEach(el => {
        el.style.opacity = '0';
        el.style.transform = 'translateY(30px)';
        observer.observe(el);
    });
}