class TimelineApp {
    constructor() {
        this.events = [];
        this.filteredEvents = [];
        this.displayedEvents = [];
        this.currentPage = 0;
        this.eventsPerPage = 20;
        this.isLoading = false;
        
        // Cache de elementos del DOM
        this.elements = {
            loading: document.getElementById('loading'),
            timeline: document.getElementById('timeline'),
            stats: document.getElementById('stats'),
            eventCount: document.getElementById('event-count'),
            loadMore: document.getElementById('load-more'),
            loadMoreBtn: document.getElementById('load-more-btn'),
            searchInput: document.getElementById('search'),
            searchBtn: document.getElementById('search-btn'),
            categoryFilter: document.getElementById('category-filter'),
            decadeFilter: document.getElementById('decade-filter'),
            yearRange: document.getElementById('year-range'),
            yearDisplay: document.getElementById('year-display'),
            modal: document.getElementById('modal'),
            modalBody: document.getElementById('modal-body'),
            modalClose: document.getElementById('modal-close')
        };
        
        this.intersectionObserver = null;
        this.searchTimeout = null;
        
        this.init();
    }
    
    async init() {
        this.setupEventListeners();
        this.setupIntersectionObserver();
        await this.loadData();
        this.populateFilters();
        this.showEvents();
    }
    
    setupEventListeners() {
        // Búsqueda
        this.elements.searchInput.addEventListener('input', () => {
            clearTimeout(this.searchTimeout);
            this.searchTimeout = setTimeout(() => this.filterEvents(), 300);
        });
        
        this.elements.searchBtn.addEventListener('click', () => this.filterEvents());
        
        // Filtros
        this.elements.categoryFilter.addEventListener('change', () => this.filterEvents());
        this.elements.decadeFilter.addEventListener('change', () => this.filterEvents());
        
        // Slider de año
        this.elements.yearRange.addEventListener('input', (e) => {
            const year = e.target.value;
            this.elements.yearDisplay.textContent = year;
            this.filterEvents();
        });
        
        // Cargar más
        this.elements.loadMoreBtn.addEventListener('click', () => this.loadMoreEvents());
        
        // Modal
        this.elements.modalClose.addEventListener('click', () => this.closeModal());
        this.elements.modal.addEventListener('click', (e) => {
            if (e.target === this.elements.modal) this.closeModal();
        });
        
        // Teclas
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') this.closeModal();
        });
    }
    
    setupIntersectionObserver() {
        const options = {
            root: null,
            rootMargin: '50px',
            threshold: 0.1
        };
        
        this.intersectionObserver = new IntersectionObserver((entries) => {
            entries.forEach(entry => {
                if (entry.isIntersecting) {
                    entry.target.classList.add('visible');
                    this.intersectionObserver.unobserve(entry.target);
                }
            });
        }, options);
    }
    
    async loadData() {
        try {
            this.showLoading(true);
            
            // Estrategia de carga inteligente basada en el tamaño
            const startTime = performance.now();
            
            try {
                // Intentar cargar el archivo completo con timeout
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 10000); // 10 segundos
                
                const response = await fetch('timeline_data.json', {
                    signal: controller.signal
                });
                
                clearTimeout(timeoutId);
                
                if (response.ok) {
                    // Verificar el tamaño de la respuesta
                    const contentLength = response.headers.get('content-length');
                    const sizeMB = contentLength ? parseInt(contentLength) / 1024 / 1024 : 0;
                    
                    console.log(`📊 Cargando ${sizeMB.toFixed(1)}MB de datos...`);
                    
                    if (sizeMB > 15) {
                        // Para archivos grandes, usar streaming o chunking
                        console.log('📦 Archivo grande detectado, cargando de forma optimizada...');
                        await this.loadDataChunked();
                        return;
                    }
                    
                    this.events = await response.json();
                } else {
                    throw new Error(`HTTP ${response.status}`);
                }
                
            } catch (error) {
                console.warn('Error cargando archivo completo:', error.message);
                
                // Fallback 1: Intentar cargar por chunks
                try {
                    await this.loadDataChunked();
                    return;
                } catch (chunkError) {
                    console.warn('Error cargando chunks:', chunkError.message);
                    
                    // Fallback 2: Archivo de muestra
                    console.log('📝 Usando datos de muestra...');
                    const sampleResponse = await fetch('timeline_data_sample.json');
                    this.events = await sampleResponse.json();
                }
            }
            
            const loadTime = performance.now() - startTime;
            console.log(`✅ Cargados ${this.events.length} eventos en ${loadTime.toFixed(0)}ms`);
            
            // Procesar y enriquecer datos
            this.processEvents();
            
        } catch (error) {
            console.error('Error crítico cargando datos:', error);
            this.showError('Error al cargar los datos. Por favor, recarga la página.');
        } finally {
            this.showLoading(false);
        }
    }
    
    async loadDataChunked() {
        // Cargar índice de chunks
        const indexResponse = await fetch('chunk_index.json');
        const chunkIndex = await indexResponse.json();
        
        console.log(`📂 Cargando ${chunkIndex.chunks.length} chunks...`);
        
        this.events = [];
        const loadPromises = [];
        
        // Cargar chunks en paralelo (máximo 3 a la vez para no saturar)
        for (let i = 0; i < chunkIndex.chunks.length; i += 3) {
            const batch = chunkIndex.chunks.slice(i, i + 3);
            const batchPromise = Promise.all(
                batch.map(async chunk => {
                    try {
                        const response = await fetch(chunk.file);
                        return await response.json();
                    } catch (error) {
                        console.warn(`Error cargando chunk ${chunk.decade}:`, error);
                        return [];
                    }
                })
            );
            loadPromises.push(batchPromise);
        }
        
        // Procesar chunks conforme van llegando
        for (const batchPromise of loadPromises) {
            const batches = await batchPromise;
            batches.forEach(chunk => {
                this.events.push(...chunk);
            });
            
            // Actualizar progreso
            console.log(`📈 Eventos cargados: ${this.events.length}`);
        }
    }
    
    processEvents() {
        this.events = this.events.map(event => {
            // Extraer fecha del título
            const dateMatch = event.title.match(/(\w+\s+\d{1,2},?\s+)?(19|20)\d{2}/);
            const year = dateMatch ? parseInt(dateMatch[0].match(/(19|20)\d{2}/)[0]) : null;
            
            // Extraer mes y día si es posible
            let month = null, day = null;
            if (dateMatch && dateMatch[1]) {
                const fullDate = dateMatch[0];
                const monthMatch = fullDate.match(/(\w+)/);
                const dayMatch = fullDate.match(/(\d{1,2})/);
                if (monthMatch) month = monthMatch[1];
                if (dayMatch) day = parseInt(dayMatch[1]);
            }
            
            // Crear preview del contenido
            const preview = event.body ? 
                event.body.substring(0, 200).replace(/<[^>]*>/g, '') + '...' : 
                'Sin descripción disponible';
            
            return {
                ...event,
                year,
                month,
                day,
                decade: year ? Math.floor(year / 10) * 10 : null,
                preview,
                searchText: `${event.title} ${event.body || ''} ${(event.entity_tags || []).join(' ')}`.toLowerCase()
            };
        }).filter(event => event.year); // Solo eventos con fecha válida
        
        // Ordenar por año
        this.events.sort((a, b) => {
            if (a.year !== b.year) return a.year - b.year;
            if (a.month && b.month && a.month !== b.month) {
                const months = ['January', 'February', 'March', 'April', 'May', 'June',
                               'July', 'August', 'September', 'October', 'November', 'December'];
                return months.indexOf(a.month) - months.indexOf(b.month);
            }
            if (a.day && b.day) return a.day - b.day;
            return 0;
        });
        
        this.filteredEvents = [...this.events];
    }
    
    populateFilters() {
        // Categorías
        const categories = new Set();
        this.events.forEach(event => {
            if (event.category_tags) {
                event.category_tags.forEach(cat => categories.add(cat));
            }
        });
        
        categories.forEach(category => {
            const option = document.createElement('option');
            option.value = category;
            option.textContent = category;
            this.elements.categoryFilter.appendChild(option);
        });
        
        // Décadas
        const decades = new Set();
        this.events.forEach(event => {
            if (event.decade) decades.add(event.decade);
        });
        
        Array.from(decades).sort((a, b) => a - b).forEach(decade => {
            const option = document.createElement('option');
            option.value = decade;
            option.textContent = `${decade}s`;
            this.elements.decadeFilter.appendChild(option);
        });
        
        // Configurar slider de año
        const years = this.events.map(e => e.year).filter(y => y);
        const minYear = Math.min(...years);
        const maxYear = Math.max(...years);
        
        this.elements.yearRange.min = minYear;
        this.elements.yearRange.max = maxYear;
        this.elements.yearRange.value = maxYear;
        this.elements.yearDisplay.textContent = 'Todos';
    }
    
    filterEvents() {
        const searchTerm = this.elements.searchInput.value.toLowerCase().trim();
        const selectedCategory = this.elements.categoryFilter.value;
        const selectedDecade = this.elements.decadeFilter.value;
        const selectedYear = parseInt(this.elements.yearRange.value);
        
        this.filteredEvents = this.events.filter(event => {
            // Filtro de búsqueda
            if (searchTerm && !event.searchText.includes(searchTerm)) {
                return false;
            }
            
            // Filtro de categoría
            if (selectedCategory && (!event.category_tags || !event.category_tags.includes(selectedCategory))) {
                return false;
            }
            
            // Filtro de década
            if (selectedDecade && event.decade != selectedDecade) {
                return false;
            }
            
            // Filtro de año (máximo)
            if (event.year > selectedYear) {
                return false;
            }
            
            return true;
        });
        
        this.currentPage = 0;
        this.displayedEvents = [];
        this.elements.timeline.innerHTML = '';
        this.updateStats();
        this.showEvents();
    }
    
    showEvents() {
        const startIndex = this.currentPage * this.eventsPerPage;
        const endIndex = startIndex + this.eventsPerPage;
        const eventsToShow = this.filteredEvents.slice(startIndex, endIndex);
        
        eventsToShow.forEach(event => {
            const eventElement = this.createEventElement(event);
            this.elements.timeline.appendChild(eventElement);
            this.intersectionObserver.observe(eventElement);
        });
        
        this.displayedEvents.push(...eventsToShow);
        this.currentPage++;
        
        // Mostrar/ocultar botón "Cargar más"
        const hasMore = endIndex < this.filteredEvents.length;
        this.elements.loadMore.classList.toggle('hidden', !hasMore);
        
        this.updateStats();
    }
    
    createEventElement(event) {
        const eventDiv = document.createElement('div');
        eventDiv.className = 'timeline-event';
        eventDiv.dataset.eventId = event.id;
        
        const imageHtml = event.image ? 
            `<img src="data/${event.image.src}" alt="${event.image.alt || ''}" class="event-image" loading="lazy" 
                 onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
             <div class="image-placeholder" style="display:none;">
                 <div class="placeholder-icon">📷</div>
                 <span>Imagen no disponible</span>
             </div>` : '';
        
        const categoryTags = (event.category_tags || []).map(tag => 
            `<span class="tag category">${tag}</span>`
        ).join('');
        
        const entityTags = (event.entity_tags || []).slice(0, 3).map(tag => 
            `<span class="tag entity">${tag}</span>`
        ).join('');
        
        eventDiv.innerHTML = `
            <div class="event-content" onclick="app.openModal('${event.id}')">
                <div class="event-date">${event.year}</div>
                <h3 class="event-title">${event.title}</h3>
                ${imageHtml}
                <p class="event-preview">${event.preview}</p>
                <div class="event-tags">
                    ${categoryTags}
                    ${entityTags}
                </div>
            </div>
        `;
        
        return eventDiv;
    }
    
    loadMoreEvents() {
        if (!this.isLoading) {
            this.showEvents();
        }
    }
    
    openModal(eventId) {
        const event = this.events.find(e => e.id === eventId);
        if (!event) return;
        
        const imageHtml = event.image ? 
            `<img src="data/${event.image.src}" alt="${event.image.alt || ''}" class="modal-image"
                 onerror="this.style.display='none'; this.nextElementSibling.style.display='block';">
             <div class="image-placeholder" style="display:none;">
                 <div class="placeholder-icon">📷</div>
                 <span>Imagen no disponible</span>
             </div>
             <p><em>${event.image.caption || ''}</em></p>` : '';
        
        const referencesHtml = event.references && event.references.length > 0 ? `
            <div class="modal-references">
                <h4>Referencias:</h4>
                <ul class="reference-list">
                    ${event.references.map(ref => {
                        const parts = ref.split(' - ');
                        const title = parts[0];
                        const url = parts[1];
                        return url ? 
                            `<li><a href="${url}" target="_blank" rel="noopener">${title}</a></li>` :
                            `<li>${ref}</li>`;
                    }).join('')}
                </ul>
            </div>
        ` : '';
        
        this.elements.modalBody.innerHTML = `
            <h2 class="modal-title">${event.title}</h2>
            ${imageHtml}
            <div class="modal-body-text">${event.body || 'Sin descripción disponible.'}</div>
            ${referencesHtml}
        `;
        
        this.elements.modal.classList.remove('hidden');
        document.body.style.overflow = 'hidden';
    }
    
    closeModal() {
        this.elements.modal.classList.add('hidden');
        document.body.style.overflow = '';
    }
    
    updateStats() {
        this.elements.eventCount.textContent = this.filteredEvents.length;
        this.elements.stats.classList.remove('hidden');
    }
    
    showLoading(show) {
        this.isLoading = show;
        this.elements.loading.classList.toggle('hidden', !show);
    }
    
    showError(message) {
        this.elements.timeline.innerHTML = `
            <div class="text-center" style="padding: 2rem; color: #dc3545;">
                <h3>Error</h3>
                <p>${message}</p>
            </div>
        `;
    }
}

// Inicializar la aplicación cuando el DOM esté listo
let app;
document.addEventListener('DOMContentLoaded', () => {
    app = new TimelineApp();
});

// Hacer que la función openModal esté disponible globalmente
window.openModal = (eventId) => {
    if (app) app.openModal(eventId);
};