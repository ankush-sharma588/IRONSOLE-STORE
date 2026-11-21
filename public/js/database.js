// IndexedDB Database Management
class IronSoleDB {
    constructor() {
        this.dbName = 'IronSoleDB';
        this.version = 1;
        this.db = null;
    }

    async init() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open(this.dbName, this.version);
            
            request.onerror = () => reject(request.error);
            request.onsuccess = () => {
                this.db = request.result;
                resolve(this.db);
            };
            
            request.onupgradeneeded = (event) => {
                const db = event.target.result;
                
                // Users store
                if (!db.objectStoreNames.contains('users')) {
                    const userStore = db.createObjectStore('users', { keyPath: 'id', autoIncrement: true });
                    userStore.createIndex('email', 'email', { unique: true });
                }
                
                // Orders store
                if (!db.objectStoreNames.contains('orders')) {
                    const orderStore = db.createObjectStore('orders', { keyPath: 'id', autoIncrement: true });
                    orderStore.createIndex('userId', 'userId', { unique: false });
                }
                
                // Analytics store
                if (!db.objectStoreNames.contains('analytics')) {
                    db.createObjectStore('analytics', { keyPath: 'id', autoIncrement: true });
                }
                
                // Contact messages store
                if (!db.objectStoreNames.contains('contacts')) {
                    db.createObjectStore('contacts', { keyPath: 'id', autoIncrement: true });
                }
            };
        });
    }

    async saveUser(userData) {
        const transaction = this.db.transaction(['users'], 'readwrite');
        const store = transaction.objectStore('users');
        
        const user = {
            ...userData,
            createdAt: new Date().toISOString(),
            lastActive: new Date().toISOString()
        };
        
        return store.add(user);
    }

    async saveOrder(orderData) {
        const transaction = this.db.transaction(['orders'], 'readwrite');
        const store = transaction.objectStore('orders');
        
        const order = {
            ...orderData,
            createdAt: new Date().toISOString(),
            status: 'completed'
        };
        
        return store.add(order);
    }

    async getAllUsers() {
        if (!this.db) await this.init();
        const transaction = this.db.transaction(['users'], 'readonly');
        const store = transaction.objectStore('users');
        return new Promise((resolve, reject) => {
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async getAllOrders() {
        if (!this.db) await this.init();
        const transaction = this.db.transaction(['orders'], 'readonly');
        const store = transaction.objectStore('orders');
        return new Promise((resolve, reject) => {
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }

    async saveAnalytics(event, data) {
        const transaction = this.db.transaction(['analytics'], 'readwrite');
        const store = transaction.objectStore('analytics');
        
        const analytics = {
            event,
            data,
            timestamp: new Date().toISOString(),
            userAgent: navigator.userAgent
        };
        
        return store.add(analytics);
    }

    async deleteUser(userId) {
        const transaction = this.db.transaction(['users'], 'readwrite');
        const store = transaction.objectStore('users');
        return store.delete(userId);
    }

    async clearAllUsers() {
        const transaction = this.db.transaction(['users'], 'readwrite');
        const store = transaction.objectStore('users');
        return store.clear();
    }

    async clearAllOrders() {
        const transaction = this.db.transaction(['orders'], 'readwrite');
        const store = transaction.objectStore('orders');
        return store.clear();
    }

    async saveContact(contactData) {
        const transaction = this.db.transaction(['contacts'], 'readwrite');
        const store = transaction.objectStore('contacts');
        
        const contact = {
            ...contactData,
            createdAt: new Date().toISOString(),
            status: 'new'
        };
        
        return store.add(contact);
    }

    async getAllContacts() {
        if (!this.db) await this.init();
        const transaction = this.db.transaction(['contacts'], 'readonly');
        const store = transaction.objectStore('contacts');
        return new Promise((resolve, reject) => {
            const request = store.getAll();
            request.onsuccess = () => resolve(request.result || []);
            request.onerror = () => reject(request.error);
        });
    }
}

// Initialize database
const ironSoleDB = new IronSoleDB();
ironSoleDB.init().then(() => {
    console.log('Iron Sole Database initialized');
}).catch(error => {
    console.error('Database initialization failed:', error);
});