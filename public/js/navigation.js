
function addIronSoleAccountLink() {
    document.querySelectorAll('.nav-links').forEach(container => {
        if (container.querySelector('[data-sheo-account-link]')) return;
        const link = document.createElement('a');
        link.href = '/account.html';
        link.className = 'nav-link';
        link.textContent = 'Account';
        link.setAttribute('data-sheo-account-link', 'true');
        if (container.tagName === 'UL' || container.tagName === 'OL') {
            const item = document.createElement('li');
            item.appendChild(link);
            container.appendChild(item);
        } else {
            container.appendChild(link);
        }
    });
}

document.addEventListener('DOMContentLoaded', addIronSoleAccountLink);

// Navigation functionality
function initializeNavigation() {
    const mobileMenuBtn = document.querySelector('.mobile-menu-btn');
    const mobileMenu = document.querySelector('.mobile-menu');
    const cartBtn = document.querySelector('.cart-btn');
    
    if (mobileMenuBtn) {
        mobileMenuBtn.addEventListener('click', function() {
            mobileMenu.classList.toggle('show');
            const icon = mobileMenuBtn.querySelector('i');
            icon.classList.toggle('fa-bars');
            icon.classList.toggle('fa-times');
        });
    }
    
    if (cartBtn) {
        cartBtn.addEventListener('click', function() {
            // Determine correct path based on current location
            const currentPath = window.location.pathname;
            if (currentPath.includes('/FOOTWARE/')) {
                window.location.href = '../cart.html';
            } else {
                window.location.href = 'cart.html';
            }
        });
    }

    document.querySelectorAll('.mobile-link').forEach(link => {
        link.addEventListener('click', function() {
            mobileMenu.classList.remove('show');
            const icon = mobileMenuBtn.querySelector('i');
            icon.classList.add('fa-bars');
            icon.classList.remove('fa-times');
        });
    });

    const navLinks = document.querySelectorAll('.nav-link');
    const sections = document.querySelectorAll('section[id]');

    window.addEventListener('scroll', function() {
        let current = '';
        sections.forEach(section => {
            const sectionTop = section.offsetTop;
            if (scrollY >= (sectionTop - 200)) {
                current = section.getAttribute('id');
            }
        });

        navLinks.forEach(link => {
            link.classList.remove('active');
            if (link.getAttribute('href') === `#${current}`) {
                link.classList.add('active');
            }
        });
    });
}

function initializeSmoothScrolling() {
    document.querySelectorAll('a[href^="#"]').forEach(anchor => {
        anchor.addEventListener('click', function (e) {
            e.preventDefault();
            const target = document.querySelector(this.getAttribute('href'));
            if (target) {
                target.scrollIntoView({
                    behavior: 'smooth',
                    block: 'start'
                });
            }
        });
    });
}