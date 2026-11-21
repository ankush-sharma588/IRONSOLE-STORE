// Modal functionality
function initializeModal() {
    const modal = document.getElementById('product-modal');
    const modalClose = document.querySelector('.modal-close');
    
    modalClose.addEventListener('click', closeModal);
    
    window.addEventListener('click', function(event) {
        if (event.target === modal) {
            closeModal();
        }
    });

    document.querySelector('.add-to-cart-btn').addEventListener('click', function() {
        const productId = modal.dataset.currentProductId;
        const size = document.getElementById('size-select').value;
        const color = document.getElementById('color-select').value;
        
        if (!size || !color) {
            alert('Please select size and color');
            return;
        }

        addToCart(productId, size, color);
        closeModal();
        showAddToCartNotification();
    });
}

function openProductModal(productId) {
    const product = products.find(p => p.id === productId);
    if (!product) return;

    const modal = document.getElementById('product-modal');
    modal.dataset.currentProductId = productId;
    
    document.getElementById('modal-product-image').src = product.image;
    document.getElementById('modal-product-name').textContent = product.name;
    document.getElementById('modal-product-category').textContent = product.category;
    document.getElementById('modal-product-price').textContent = `$${product.price}`;
    document.getElementById('modal-product-description').textContent = product.description;
    
    const sizeSelect = document.getElementById('size-select');
    sizeSelect.innerHTML = '<option value="">Select Size</option>' + 
        product.sizes.map(size => `<option value="${size}">${size}</option>`).join('');
    
    const colorSelect = document.getElementById('color-select');
    colorSelect.innerHTML = '<option value="">Select Color</option>' + 
        product.colors.map(color => `<option value="${color}">${color}</option>`).join('');
    
    modal.style.display = 'block';
    document.body.style.overflow = 'hidden';
}

function closeModal() {
    const modal = document.getElementById('product-modal');
    modal.style.display = 'none';
    document.body.style.overflow = 'auto';
}