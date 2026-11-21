// Cart functionality
function readCart() {
    try {
        const value = JSON.parse(localStorage.getItem('ironSoleCart') || '[]');
        return Array.isArray(value) ? value : [];
    } catch { return []; }
}
let cart = readCart();

function addToCart(productId, size, color) {
    cart = readCart();
    // A new shopping session must not inherit a completed COD order's saved checkout identity.
    if (cart.length === 0) {
        localStorage.removeItem('ironSoleCurrentOrder');
        localStorage.removeItem('ironSoleCheckoutIdentity');
        localStorage.removeItem('ironSolePaymentMethod');
        localStorage.removeItem('ironSoleOrderData');
    }
    const productList = typeof products !== 'undefined' ? products : (window.products || []);
    const product = productList.find(p => String(p.id) === String(productId));
    if (!product) return;

    const cartItem = {
        id: `${productId}-${size}-${color}`,
        productId: productId,
        name: product.name,
        price: product.price,
        image: product.image,
        size: size,
        color: color,
        quantity: 1
    };

    const existingItem = cart.find(item => item.id === cartItem.id);
    if (existingItem) {
        if (Number(existingItem.quantity) >= 20) { alert('Maximum 20 units per size and colour.'); return; }
        existingItem.quantity = Number(existingItem.quantity || 0) + 1;
    } else {
        cart.push(cartItem);
    }

    localStorage.setItem('ironSoleCart', JSON.stringify(cart));
    updateCartCount();
}

function updateCartCount() {
    cart = readCart();
    const totalItems = cart.reduce((sum, item) => sum + (Number(item.quantity) || 0), 0);
    const cartCount = document.querySelector('.cart-count');
    if (!cartCount) return;
    cartCount.textContent = totalItems;
    
    if (totalItems > 0) {
        cartCount.classList.add('show');
    } else {
        cartCount.classList.remove('show');
    }
}

function showAddToCartNotification() {
    const notification = document.createElement('div');
    notification.style.cssText = `
        position: fixed;
        top: 100px;
        right: 20px;
        background: var(--gradient-power);
        color: white;
        padding: 16px 24px;
        border-radius: 8px;
        box-shadow: var(--shadow-card);
        z-index: 3000;
        animation: slideInRight 0.3s ease-out;
    `;
    notification.innerHTML = `
        <div style="display: flex; align-items: center; gap: 8px;">
            <i class="fas fa-check-circle"></i>
            <span>Added to cart!</span>
        </div>
    `;

    document.body.appendChild(notification);

    setTimeout(() => {
        notification.style.animation = 'slideOutRight 0.3s ease-out';
        setTimeout(() => {
            document.body.removeChild(notification);
        }, 300);
    }, 3000);
}