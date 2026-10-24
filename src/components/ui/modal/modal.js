import './modal.css';
import { escapeHTML, safeImageUrl } from '../../../utils/security.js';
import { siteConfig } from '../../../site-config.js';
import { iconMarkup } from '../../../utils/icons.js';
import { toggleFavorito, esFavorito } from '../../../utils/favorites.js';
import { getEjemplares } from '../../../supabase-config.js';
// CAMBIO DE SEGURIDAD: todo campo que viene de la base de datos (especie,
// genetica, sexo, estatus, imagen_url, id...) se inserta mas abajo dentro
// de `innerHTML`. Antes se interpolaba sin escapar, lo que permitia XSS
// almacenado si esos campos llegaban manipulados. Ahora se sanea con
// escapeHTML()/safeImageUrl() antes de insertarse en cualquier plantilla.

let currentList = [];
let currentIndex = 0;
let keyListenerBound = false;
let resizeListenerBound = false;
let filtersListenerBound = false;

// Piso de tamaño para la genética -- por debajo de esto ya no se
// reduce más aunque el texto siga sin caber en 2 renglones (se deja
// que rompa a una 3ra línea en vez de volverse ilegible).
const GENETICA_MIN_FONT_PX = 13;

// Lista COMPLETA de ejemplares navegables (Disponible + Apartado, sin
// filtros de catálogo ni paginación). Se carga una sola vez al abrir
// la modal y alimenta tanto la navegación Anterior/Siguiente como la
// sección "Otros ejemplares" de la parte inferior.
//
// CAMBIO (se agregó Apartado): antes solo traía "Disponible". Vendido
// y Holdback siguen quedando fuera a propósito -- no tiene mucho caso
// ofrecerle a alguien navegar hacia un ejemplar ya vendido o que ni
// siquiera está a la venta.
let allNavigableEjemplares = [];
let allNavigableLoaded = false;

// CAMBIO (símbolo de género): devuelve el símbolo y su clase de color según
// el sexo: "Macho" -> ♂ (.gender-male, azul), "Hembra" -> ♀ (.gender-female,
// rosa); cualquier otro valor -> null (sin símbolo). Ignora mayúsculas y
// espacios. U+FE0E fuerza la versión de texto del símbolo; sin él, iOS/Android
// pueden dibujarlo como emoji de color y el azul/rosa no se aplicaría.
function infoGenero(valor) {
    const v = String(valor || '').trim().toLowerCase();
    if (v === 'macho') return { simbolo: '\u2642\uFE0E', clase: 'gender-male' };
    if (v === 'hembra') return { simbolo: '\u2640\uFE0E', clase: 'gender-female' };
    return null;
}

/**
 * Genera la URL de WhatsApp y el texto del botón según el estatus del ejemplar
 */
export function getWhatsAppDetails(ejemplar) {
    const especie = ejemplar.especie || 'ejemplar';
    const id = ejemplar.id ? `#${ejemplar.id}` : 'sin ID';
    const estatus = (ejemplar.estatus || '').toLowerCase().trim();

    let mensaje = '';
    let btnText = '';

    const marca = siteConfig.brandName;

    switch (estatus) {
        case 'disponible':
            mensaje = `Hola, ${marca}. Me interesa el ejemplar ${especie} con ID ${id}. ¿Continúa disponible?`;
            btnText = 'Consultar por WhatsApp';
            break;
        case 'apartado':
            mensaje = `Hola, ${marca}. Me interesa el ejemplar ${especie} con ID ${id} que aparece como Apartado. ¿Sigue disponible o ya fue separado?`;
            btnText = 'Preguntar por disponibilidad';
            break;
        case 'vendido':
            mensaje = `Hola, ${marca}. Vi el ejemplar ${especie} con ID ${id} pero aparece como Vendido. ¿Tienen ejemplares similares disponibles?`;
            btnText = 'Preguntar por similares';
            break;
        case 'holdback':
            mensaje = `Hola, ${marca}. Me interesa el ejemplar ${especie} con ID ${id} que aparece como Holdback. ¿Está disponible para venta o es de reserva?`;
            btnText = 'Consultar disponibilidad';
            break;
        default:
            mensaje = `Hola, ${marca}. Me interesa el ejemplar ${especie} con ID ${id}. ¿Podrían darme más información?`;
            btnText = 'Consultar por WhatsApp';
    }

    const url = `https://wa.me/${siteConfig.whatsappNumber}?text=${encodeURIComponent(mensaje)}`;
    return { url, btnText };
}

/**
 * Filtra los ejemplares navegables (Disponible + Apartado), excluyendo
 * el ejemplar actualmente abierto. Trabaja sobre la lista COMPLETA
 * (allNavigableEjemplares), no sobre currentList.
 */
function getOtrosNavegables(ejemplarActual) {
    return allNavigableEjemplares.filter(ejemplar =>
        ejemplar &&
        ejemplar.id !== ejemplarActual.id
    );
}

/**
 * Carga (una sola vez) TODOS los ejemplares con estatus "Disponible" o
 * "Apartado" desde Supabase, sin aplicar filtros de catálogo ni
 * paginación.
 */
async function cargarTodosLosNavegables() {
    if (allNavigableLoaded) return;

    try {
        // Pedimos un límite alto para traer todos los navegables.
        // Si tienes muchísimos ejemplares (>1000) considera paginar
        // esta carga, pero para un catálogo de reptiles es más que suficiente.
        const resultado = await getEjemplares({ page: 1, limit: 500 }) || [];

        allNavigableEjemplares = resultado.filter(e => {
            if (!e || !e.estatus) return false;
            const estatusNorm = e.estatus.toLowerCase().trim();
            return estatusNorm === 'disponible' || estatusNorm === 'apartado';
        });

        allNavigableLoaded = true;
    } catch (error) {
        console.error('Error al cargar todos los ejemplares navegables:', error);
        allNavigableEjemplares = [];
    }
}

/**
 * Inicializa y escucha eventos globales de la modal
 */
export function initModalEvents() {
    const modalElement = document.getElementById('modal-overlay');
    const closeBtn = document.getElementById('modal-close-btn');

    if (!modalElement) return;

    if (closeBtn && !closeBtn.dataset.bound) {
        closeBtn.addEventListener('click', closeModal);
        closeBtn.dataset.bound = 'true';
    }

    if (!modalElement.dataset.bound) {
        modalElement.addEventListener('click', (e) => {
            if (e.target === modalElement) closeModal();
        });
        modalElement.dataset.bound = 'true';
    }

    if (!keyListenerBound) {
        window.addEventListener('keydown', handleKeyPress);
        keyListenerBound = true;
    }

    if (!resizeListenerBound) {
        // CAMBIO (genética se ajusta a 2 renglones): al cambiar el
        // ancho de la ventana (o rotar el celular), el tamaño
        // "natural" por CSS puede cambiar (móvil vs. el @media de
        // escritorio) y el ancho disponible para el texto también --
        // hay que recalcular, no basta con haberlo hecho una sola vez
        // al abrir. Debounced para no recalcular en cada pixel
        // mientras se arrastra el borde de la ventana.
        let resizeTimeoutId = null;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimeoutId);
            resizeTimeoutId = setTimeout(() => {
                const modal = document.getElementById('modal-overlay');
                if (!modal || !modal.classList.contains('is-open')) return;
                ajustarTamanoGenetica(modal.querySelector('.modal-genetics-badge'));
            }, 150);
        });
        resizeListenerBound = true;
    }

    // CAMBIO (filtros con la modal abierta): si el catálogo avisa que los
    // filtros cambiaron, la modal se cierra para no navegar sobre una
    // lista desactualizada. Requiere que filters.js/catalog.js haga
    // document.dispatchEvent(new CustomEvent('catalog:filters-changed')).
    if (!filtersListenerBound) {
        document.addEventListener('catalog:filters-changed', () => {
            if (modalElement.classList.contains('is-open')) closeModal();
        });
        filtersListenerBound = true;
    }

    // CAMBIO: el lightbox de zoom táctil se prepara una sola vez junto
    // con el resto de eventos de la modal.
    initLightbox();
}

/**
 * Manejador de eventos de teclado (Esc, Flecha Izquierda, Flecha Derecha)
 */
function handleKeyPress(e) {
    const modalElement = document.getElementById('modal-overlay');
    if (!modalElement || !modalElement.classList.contains('is-open')) return;

    // CAMBIO: con el lightbox abierto, Esc solo cierra el lightbox (no la
    // ficha completa) y las flechas no cambian de ejemplar por detrás.
    if (isLightboxOpen()) {
        if (e.key === 'Escape') closeLightbox();
        return;
    }

    if (e.key === 'Escape') {
        closeModal();
    } else if (e.key === 'ArrowLeft') {
        navigateModal('prev');
    } else if (e.key === 'ArrowRight') {
        navigateModal('next');
    }
}

/**
 * Abre la modal con el ejemplar seleccionado y el contexto del catálogo
 *
 * CAMBIO (navegación sobre TODO el catálogo visible, no solo la
 * página cargada): antes, "Anterior/Siguiente" y el contador
 * ("Ejemplar X de N") navegaban sobre `todosLosEjemplares` tal cual
 * lo pasaba catalog.js -- que por la paginación del catálogo público
 * (8 por página) solo traía los ejemplares de la página que estaba
 * cargada en el momento del clic. La sección "Otros ejemplares" de
 * abajo, en cambio, siempre usó la lista completa -- por eso ahí sí
 * aparecían todos y arriba no. Ahora, si el ejemplar abierto está
 * Disponible o Apartado, currentList pasa a ser esa misma lista
 * completa, y se busca su índice real ahí dentro. Para
 * Vendido/Holdback -- que NO forman parte de allNavigableEjemplares --
 * se conserva el comportamiento anterior (navegar sobre lo que el
 * catálogo tenía cargado, o quedar aislado si no se pasó nada), igual
 * que ya se hacía al hacer clic en un "other-card" que no estaba en
 * la lista actual.
 */
export async function openModal(ejemplar, todosLosEjemplares = [], indexActual = 0) {
    const modalElement = document.getElementById('modal-overlay');
    if (!modalElement) return;

    initModalEvents();

    // Cargamos TODOS los navegables ANTES de decidir la lista de
    // navegación (antes se cargaba después, cuando currentList ya
    // había quedado fijada a la página parcial).
    await cargarTodosLosNavegables();

    const estatusEjemplar = (ejemplar.estatus || '').toLowerCase().trim();
    const listaCatalogo = Array.isArray(todosLosEjemplares) ? todosLosEjemplares : [];
    const idxEnCatalogo = listaCatalogo.findIndex(e => String(e.id) === String(ejemplar.id));

    // CAMBIO (paginación respeta los filtros): antes, para Disponible y
    // Apartado se IGNORABA la lista que manda catalog.js y se navegaba
    // sobre allNavigableEjemplares (todo el inventario sin filtrar). Por
    // eso salía "Ejemplar 1 de 25" con 4 resultados filtrados. Y por eso
    // fallaba solo en algunos filtros: Holdback/Vendido no están en esa
    // lista completa, así que con ellos (p. ej. Holdback + Hembra) sí se
    // usaba la lista filtrada. Ahora la prioridad es:
    //  1) la lista que pasa el catálogo (lo visible tras filtrar), si
    //     contiene al ejemplar abierto -> "Ejemplar X de Y" con Y filtrado;
    //  2) si no se pasó lista (apertura sin catálogo, p. ej. destacados),
    //     la lista completa de navegables, como antes;
    //  3) si nada aplica, el ejemplar solo.
    // El índice se busca por id, no se confía en indexActual.
    if (idxEnCatalogo >= 0) {
        currentList = listaCatalogo;
        currentIndex = idxEnCatalogo;
    } else if ((estatusEjemplar === 'disponible' || estatusEjemplar === 'apartado') && allNavigableEjemplares.length > 0) {
        const idxEnTodos = allNavigableEjemplares.findIndex(e => String(e.id) === String(ejemplar.id));
        if (idxEnTodos >= 0) {
            currentList = allNavigableEjemplares;
            currentIndex = idxEnTodos;
        } else {
            currentList = [ejemplar];
            currentIndex = 0;
        }
    } else {
        currentList = [ejemplar];
        currentIndex = 0;
    }

    if (!currentList[currentIndex]) return; // lista vacía: nada que mostrar

    renderModalContent(currentList[currentIndex]);

    modalElement.classList.add('is-open');
    bloquearScrollPagina(true);
}

/**
 * Cierra la modal y restablece el scroll
 */
export function closeModal() {
    const modalElement = document.getElementById('modal-overlay');
    if (!modalElement) return;

    closeLightbox();
    modalElement.classList.remove('is-open');
    bloquearScrollPagina(false);
}

/**
 * CAMBIO (doble barra de scroll): antes solo se ponía overflow: hidden en
 * <body>. Si el sitio define el scroll en <html> (overflow-y: scroll,
 * scrollbar-gutter...), la barra de la página seguía visible junto a la
 * de la ficha. Ahora se bloquea en <html> Y en <body> (clase modal-open,
 * ver modal.css) para que el único scroll sea el de la modal; al cerrar
 * se restablece todo.
 */
function bloquearScrollPagina(bloquear) {
    document.documentElement.classList.toggle('modal-open', bloquear);
    document.body.classList.toggle('modal-open', bloquear);
    document.body.style.overflow = bloquear ? 'hidden' : '';
}

/**
 * Reduce el font-size de .modal-genetics-badge (en pasos de 1px) hasta
 * que su contenido quepa en máximo 2 renglones, partiendo SIEMPRE del
 * tamaño que le toca por las reglas normales de CSS (1.25rem en móvil,
 * 2rem en el @media de escritorio) -- nunca se acumula un achicado
 * sobre un achicado anterior de un render previo.
 *
 * CAMBIO: genéticas largas ("ALBINO (KAHL) 50% HET ANERY T1 50% HET
 * ANERY T2") desbordaban a 3+ renglones con el tamaño fijo. Como el
 * largo del texto varía por ejemplar y no hay forma de saberlo desde
 * CSS puro, se mide en JS después de insertar el HTML: se recalcula
 * el alto máximo de "2 líneas" EN CADA vuelta del bucle (no una sola
 * vez al inicio) porque line-height es "normal" -- es decir, depende
 * del font-size actual, y ese también va bajando en cada vuelta.
 */
function ajustarTamanoGenetica(el) {
    if (!el) return;

    el.style.fontSize = '';

    let fontSizePx = parseFloat(window.getComputedStyle(el).fontSize);
    let intentos = 0;

    while (intentos < 40) {
        const lineHeightPx = parseFloat(window.getComputedStyle(el).lineHeight) || fontSizePx * 1.15;
        const maxHeightPx = (lineHeightPx * 4) + 2; // +2px de margen de redondeo

        if (el.scrollHeight <= maxHeightPx || fontSizePx <= GENETICA_MIN_FONT_PX) break;

        fontSizePx -= 1;
        el.style.fontSize = `${fontSizePx}px`;
        intentos++;
    }
}

/**
 * Actualiza el contenido con transición de opacidad y leve desplazamiento
 */
function updateModalContent(nuevoEjemplar) {
    const content = document.getElementById('modal-body-content');
    if (!content) return;

    content.classList.add('fade-out');

    setTimeout(() => {
        renderModalContent(nuevoEjemplar);
        content.classList.remove('fade-out');
        content.classList.add('fade-in');

        setTimeout(() => {
            content.classList.remove('fade-in');
        }, 300);
    }, 200);
}

/**
 * Navega al ejemplar anterior/siguiente dentro de la lista actual (circular)
 */
function navigateModal(direction) {
    if (!currentList || currentList.length <= 1) return;

    if (direction === 'prev') {
        currentIndex = (currentIndex - 1 + currentList.length) % currentList.length;
    } else if (direction === 'next') {
        currentIndex = (currentIndex + 1) % currentList.length;
    }

    updateModalContent(currentList[currentIndex]);
}

/**
 * Renderiza la estructura interna de la modal
 */
function renderModalContent(ejemplar = {}) {
    const content = document.getElementById('modal-body-content');
    if (!content) return;

    const imagenes = [ejemplar.imagen_url, ejemplar.imagen_url_2, ejemplar.imagen_url_3]
        .filter(url => typeof url === 'string' && url.trim() !== '');

    const imagenPrincipal = safeImageUrl(imagenes[0]);

    const especie = escapeHTML(ejemplar.especie || 'Reptil');
    const genetica = escapeHTML(ejemplar.genetica || 'Nominal');
    const sexo = escapeHTML(ejemplar.sexo || 'Sin sexar');
    // CAMBIO (símbolo de género): ♂ / ♀ DESPUÉS del texto del sexo, en azul /
    // rosa (ver .gender-male / .gender-female en modal.css); sin símbolo para
    // 'Sin sexar' u otros valores. Va en un <span> aparte (aria-hidden) para
    // no alterar lo que lee un lector de pantalla.
    const genero = infoGenero(ejemplar.sexo);
    const sexoHtml = genero
        ? `${sexo}<span class="gender-symbol ${genero.clase}" aria-hidden="true">${genero.simbolo}</span>`
        : sexo;
    // Restaurado: estas dos líneas se habían borrado por error al mover el
    // símbolo de género y provocaban "estatusNormalizado is not defined".
    const estatus = escapeHTML((ejemplar.estatus || 'Disponible').trim());
    const estatusNormalizado = (ejemplar.estatus || 'Disponible').trim().toLowerCase();
    const idEjemplar = escapeHTML(ejemplar.id ? `${ejemplar.id}` : 'N/A');
    const anio = escapeHTML(ejemplar.nacimiento ? String(ejemplar.nacimiento).substring(0, 4) : 'N/A');

    const precioFormat = new Intl.NumberFormat('es-MX', {
        style: 'currency',
        currency: 'MXN',
        minimumFractionDigits: 0
    }).format(Number(ejemplar.precio) || 0);

    const isDisponible = estatusNormalizado === 'disponible';

    const { url: linkWhatsApp, btnText } = getWhatsAppDetails(ejemplar);

    const statusClass = escapeHTML(`status-${estatusNormalizado.replace(/\s+/g, '-')}`);
    const btnClass = isDisponible ? 'btn-available' : 'btn-unavailable';

    // Sección inferior: TODOS los navegables (Disponible + Apartado),
    // sin excluir los que no están en currentList. Al hacer clic se
    // abre un modal "aislado" con ese ejemplar si no está en
    // currentList (no debería pasar casi nunca ahora, ver openModal()).
    const otrosNavegables = getOtrosNavegables(ejemplar);

    let otrosEjemplaresHTML = '';
    if (otrosNavegables.length > 0) {
        otrosEjemplaresHTML = `
            <div class="modal-others-grid">
                ${otrosNavegables.map((item) => {
                    const itemImg = safeImageUrl(item.imagen_url);
                    const itemEspecie = escapeHTML(item.especie || 'Reptil');
                    const itemPrecio = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN', minimumFractionDigits: 0 }).format(Number(item.precio) || 0);
                    const itemEstatus = escapeHTML((item.estatus || 'Disponible').trim());
                    const itemEstatusClass = escapeHTML(`status-${(item.estatus || 'Disponible').trim().toLowerCase().replace(/\s+/g, '-')}`);

                    return `
                        <div class="other-card" data-id="${escapeHTML(String(item.id))}">
                            <div class="other-card-img-wrapper">
                                <img src="${itemImg}" alt="${itemEspecie}" />
                            </div>
                            <div class="other-card-info">
                                <span class="other-card-species">${itemEspecie}</span>
                                <span class="other-card-price">${itemPrecio}</span>
                                <span class="other-card-status ${itemEstatusClass}">${itemEstatus}</span>
                            </div>
                        </div>
                    `;
                }).join('')}
            </div>
        `;
    } else {
        otrosEjemplaresHTML = `<p class="no-others-message">No hay más ejemplares disponibles ni apartados en este momento</p>`;
    }

    content.innerHTML = `
        <div class="modal-main-layout">
            <!-- Columna Izquierda: Imagen Principal sin etiqueta flotante -->
            <div class="modal-col-left">
                <div class="modal-image-main-wrapper" id="zoom-wrapper">
                    <img id="modal-main-img" src="${imagenPrincipal}" alt="${especie}" class="modal-main-img" />
                </div>
                ${imagenes.length > 1 ? `
                    <div class="modal-thumbnails">
                        ${imagenes.map((img, idx) => {
                            const safeImg = safeImageUrl(img);
                            return `
                            <div class="modal-thumb-wrapper">
                                <img src="${safeImg}" class="modal-thumb ${idx === 0 ? 'active' : ''}" data-src="${safeImg}" alt="Miniatura ${idx + 1}" />
                            </div>
                        `;
                        }).join('')}
                    </div>
                ` : ''}
            </div>

            <!-- Columna Derecha: Navegación + Detalles -->
            <div class="modal-col-right">

                <!-- Cabecera -->
                <div class="modal-header-info">
                    <div class="modal-header-titles">
                        <h1 class="modal-title-species">${especie}</h1>
                        <span class="modal-genetics-badge">${genetica}</span>
                    </div>
                    <div class="modal-quick-actions">
                        <button type="button" class="btn-icon-round btn-favorito ${esFavorito(ejemplar.id) ? 'is-active' : ''}" id="btn-favorito" aria-label="Guardar en favoritos" aria-pressed="${esFavorito(ejemplar.id)}">
                            ${iconMarkup('heart')}
                        </button>
                        <button type="button" class="btn-icon-round btn-compartir" id="btn-compartir" aria-label="Compartir ejemplar">
                            ${iconMarkup('share')}
                        </button>
                    </div>
                </div>

                <!-- Cuadrícula de Datos (Estatus visible aquí) -->
                <div class="modal-details-grid">
                    <div class="detail-item">
                        <label>SEXO</label>
                        <span>${sexoHtml}</span>
                    </div>
                    <div class="detail-item">
                        <label>AÑO NACIMIENTO</label>
                        <span>${anio}</span>
                    </div>
                    <div class="detail-item">
                        <label>ID EJEMPLAR</label>
                        <span>${idEjemplar}</span>
                    </div>
                    <div class="detail-item">
                        <label>ESTATUS</label>
                        <span class="detail-status-text ${statusClass}">${estatus}</span>
                    </div>
                </div>

                <!-- Precio -->
                <div class="modal-price-box">
                    <span class="modal-price-label">PRECIO:</span>
                    <span class="modal-price">${precioFormat} MXN</span>
                </div>

                <!-- Botón de WhatsApp -->
                <a href="${linkWhatsApp}" target="_blank" rel="noopener noreferrer" class="btn-whatsapp ${btnClass}">
                    <svg viewBox="0 0 24 24" width="22" height="22" fill="currentColor">
                        <path d="M12.031 6.172c-3.181 0-5.767 2.586-5.768 5.766-.001 1.299.425 2.5 1.144 3.473l-.751 2.74 2.802-.735c.937.511 2.012.808 3.153.808 3.18 0 5.767-2.586 5.768-5.766.001-3.18-2.585-5.766-5.768-5.766zm3.327 8.2c-.145.405-.838.774-1.164.823-.326.049-.751.084-2.158-.468-1.785-.701-2.922-2.522-3.011-2.641-.088-.119-.723-.961-.723-1.832 0-.871.458-1.301.621-1.478.163-.177.355-.222.473-.222.119 0 .237 0 .341.006.109.006.255-.042.399.304.145.346.495 1.209.539 1.298.044.089.074.193.015.311-.059.119-.089.193-.177.296-.089.104-.187.232-.267.311-.089.089-.182.186-.078.365.104.178.463.765 1.001 1.244.692.617 1.275.808 1.454.897.178.089.282.074.385-.044.104-.119.444-.518.563-.696.119-.178.237-.148.399-.089.163.059 1.035.488 1.213.577.178.089.296.133.341.207.045.074.045.43-.1 0.835z"/>
                    </svg>
                    ${btnText}
                </a>

                <!-- Barra de Navegación -->
                <div class="modal-nav-bar">
                    <button type="button" class="modal-nav-btn" id="modal-prev-btn" aria-label="Anterior">
                        ‹ Anterior
                    </button>
                    <span class="modal-counter">Ejemplar ${currentIndex + 1} de ${currentList.length}</span>
                    <button type="button" class="modal-nav-btn" id="modal-next-btn" aria-label="Siguiente">
                        Siguiente ›
                    </button>
                </div>

            </div>
        </div>

        <!-- Otros Ejemplares Disponibles -->
        <div class="modal-others-section">
            <h3 class="modal-others-title">Otros ejemplares disponibles y apartados</h3>
            ${otrosEjemplaresHTML}
        </div>
    `;

    ajustarTamanoGenetica(content.querySelector('.modal-genetics-badge'));

    // Activar Zoom Interactivo (Lupa)
    const zoomWrapper = content.querySelector('#zoom-wrapper');
    const mainImg = content.querySelector('#modal-main-img');
    setupInteractiveZoom(zoomWrapper, mainImg);

    // Activar selector de imágenes miniatura
    const thumbs = content.querySelectorAll('.modal-thumb');
    thumbs.forEach(thumb => {
        thumb.onclick = () => {
            thumbs.forEach(t => t.classList.remove('active'));
            thumb.classList.add('active');
            if (mainImg) {
                mainImg.style.opacity = '0.4';
                setTimeout(() => {
                    mainImg.src = thumb.dataset.src;
                    mainImg.style.opacity = '1';
                }, 150);
            }
        };
    });

    // Eventos de Navegación
    const prevBtn = content.querySelector('#modal-prev-btn');
    const nextBtn = content.querySelector('#modal-next-btn');

    if (prevBtn) prevBtn.onclick = () => navigateModal('prev');
    if (nextBtn) nextBtn.onclick = () => navigateModal('next');

    // Eventos para seleccionar otros ejemplares disponibles.
    // Ahora se busca el ejemplar por ID en TODA la lista de disponibles.
    // Si no está en currentList, se abre en modo "aislado" (solo ese ejemplar).
    const otherCards = content.querySelectorAll('.other-card');
    otherCards.forEach(card => {
        card.onclick = () => {
            const id = card.dataset.id;
            const item = allNavigableEjemplares.find(e => String(e.id) === String(id));
            if (!item) return;

            const idxEnCurrent = currentList.findIndex(e => String(e.id) === String(id));

            if (idxEnCurrent >= 0) {
                // Está en la lista actual: navegamos normal
                currentIndex = idxEnCurrent;
                updateModalContent(currentList[currentIndex]);
            } else {
                // No está en la lista filtrada: abrimos "aislado"
                currentList = [item];
                currentIndex = 0;
                updateModalContent(item);
            }
        };
    });

    // Favorito: guarda/quita el id en localStorage y refleja el estado
    // en el ícono al instante (ver utils/favorites.js -- no necesita
    // backend ni cuenta del visitante).
    const favoritoBtn = content.querySelector('#btn-favorito');
    if (favoritoBtn) {
        favoritoBtn.onclick = () => {
            const activo = toggleFavorito(ejemplar.id);
            favoritoBtn.classList.toggle('is-active', activo);
            favoritoBtn.setAttribute('aria-pressed', String(activo));
        };
    }

    // Compartir: usa el share sheet nativo si el navegador lo soporta
    // (celulares, la mayoría de navegadores modernos); si no, cae a
    // copiar el link al portapapeles y avisa brevemente en el propio
    // botón, sin depender de ningún sistema de notificaciones extra.
    const compartirBtn = content.querySelector('#btn-compartir');
    if (compartirBtn) {
        compartirBtn.onclick = () => compartirEjemplar(ejemplar, compartirBtn);
    }
}

/**
 * Comparte el ejemplar actual: share sheet nativo si existe, o copiar
 * el link al portapapeles como respaldo.
 */
async function compartirEjemplar(ejemplar, boton) {
    const url = `${location.origin}${location.pathname}?ejemplar=${ejemplar.id}`;
    const titulo = `${ejemplar.especie || 'Reptil'} - ${ejemplar.genetica || 'Nominal'}`;

    try {
        if (navigator.share) {
            await navigator.share({ title: titulo, url });
            return;
        }
        await navigator.clipboard.writeText(url);
        mostrarFeedbackBoton(boton, '¡Copiado!');
    } catch (error) {
        if (error?.name !== 'AbortError') {
            console.error('Error al compartir:', error);
        }
    }
}

/**
 * Feedback momentáneo dentro del propio botón (sin depender de un
 * sistema de toasts que el catálogo público no tiene, a diferencia
 * del admin).
 */
function mostrarFeedbackBoton(boton, texto) {
    const original = boton.innerHTML;
    boton.classList.add('is-confirmado');
    boton.innerHTML = `<span class="btn-feedback-text">${texto}</span>`;

    setTimeout(() => {
        boton.innerHTML = original;
        boton.classList.remove('is-confirmado');
    }, 1500);
}

/**
 * Zoom de la imagen principal.
 *
 * CAMBIO (zoom):
 *  - Táctil (móvil/tablet): un toque abre el LIGHTBOX a pantalla completa
 *    (pellizco, paneo, doble toque, deslizar para cerrar). Antes solo
 *    escalaba 1.8x al centro y no se podía explorar la imagen.
 *  - Mouse (escritorio): ahora es un TOGGLE. Click = ampliar, click de
 *    nuevo = volver al tamaño original. Mientras está ampliada, la lupa
 *    sigue al cursor; al salir del recuadro se restablece.
 */
function esInteraccionTactil(e) {
    if (e && e.pointerType) return e.pointerType !== 'mouse';
    return window.matchMedia('(hover: none)').matches;
}

function setupInteractiveZoom(wrapper, img) {
    if (!wrapper || !img) return;

    let ampliada = false;

    const moverOrigen = (e) => {
        const rect = wrapper.getBoundingClientRect();
        const x = ((e.clientX - rect.left) / rect.width) * 100;
        const y = ((e.clientY - rect.top) / rect.height) * 100;
        img.style.transformOrigin = `${x}% ${y}%`;
    };

    const restablecer = () => {
        ampliada = false;
        wrapper.classList.remove('is-zoomed');
        img.style.transform = 'scale(1)';
        setTimeout(() => {
            if (!ampliada) img.style.transformOrigin = 'center center';
        }, 200);
    };

    wrapper.onclick = (e) => {
        if (esInteraccionTactil(e)) {
            openLightbox(img.currentSrc || img.src, img.alt);
            return;
        }

        if (ampliada) {
            restablecer();
        } else {
            ampliada = true;
            wrapper.classList.add('is-zoomed');
            moverOrigen(e);
            img.style.transform = 'scale(2)';
        }
    };

    // Solo mouse: los toques también disparan pointermove y no deben mover la lupa.
    wrapper.onpointermove = (e) => {
        if (e.pointerType !== 'mouse' || !ampliada) return;
        moverOrigen(e);
    };

    wrapper.onpointerleave = (e) => {
        if (e.pointerType !== 'mouse' || !ampliada) return;
        restablecer();
    };
}

/* ============================================================
   LIGHTBOX TÁCTIL (zoom a pantalla completa, sin librerías)
   - Pellizco para ampliar (el punto entre los dedos queda fijo).
   - Paneo con un dedo cuando la imagen está ampliada.
   - Doble toque: amplía en ese punto / vuelve al tamaño original.
   - Deslizar hacia abajo (o arriba) con la imagen sin ampliar: cierra.
   El marcado vive en index.html (#modal-lightbox); si faltara, se crea
   aquí con el mismo contenido para que nunca falle.
   ============================================================ */
const LIGHTBOX_MAX_SCALE = 5;
const LIGHTBOX_DOUBLE_TAP_SCALE = 2.5;
const LIGHTBOX_DOUBLE_TAP_MS = 300;
const LIGHTBOX_TAP_SLOP_PX = 10;
const LIGHTBOX_CLOSE_DRAG_PX = 110;

const LIGHTBOX_MARKUP = `
    <button type="button" class="lightbox-close" id="lightbox-close-btn" aria-label="Cerrar imagen">&times;</button>
    <div class="lightbox-stage" id="lightbox-stage">
        <img id="lightbox-img" class="lightbox-img" alt="" draggable="false" />
    </div>
    <p class="lightbox-hint">Pellizca para ampliar · Doble toque · Desliza para cerrar</p>
`;

const lb = {
    el: null,
    stage: null,
    img: null,
    scale: 1,
    tx: 0,
    ty: 0,
    pointers: new Map(),
    pinch: null,
    pan: null,
    lastTap: { time: 0, x: 0, y: 0 },
    dragClosing: false,
    hintTimer: null
};

function limitar(valor, min, max) {
    return Math.min(max, Math.max(min, valor));
}

function isLightboxOpen() {
    return !!lb.el && lb.el.classList.contains('is-open');
}

function initLightbox() {
    if (lb.el) return;

    let el = document.getElementById('modal-lightbox');
    if (!el) {
        el = document.createElement('div');
        el.id = 'modal-lightbox';
        el.className = 'modal-lightbox';
        el.setAttribute('role', 'dialog');
        el.setAttribute('aria-modal', 'true');
        el.setAttribute('aria-hidden', 'true');
        el.innerHTML = LIGHTBOX_MARKUP;
        document.body.appendChild(el);
    }

    lb.el = el;
    lb.stage = el.querySelector('#lightbox-stage');
    lb.img = el.querySelector('#lightbox-img');

    const closeBtn = el.querySelector('#lightbox-close-btn');
    if (closeBtn) closeBtn.addEventListener('click', closeLightbox);

    lb.stage.addEventListener('pointerdown', onLightboxDown);
    lb.stage.addEventListener('pointermove', onLightboxMove);
    lb.stage.addEventListener('pointerup', onLightboxUp);
    lb.stage.addEventListener('pointercancel', onLightboxUp);

    // Al rotar el celular cambia el área visible: se reacomoda el paneo.
    window.addEventListener('resize', () => {
        if (!isLightboxOpen()) return;
        clampLightboxPan();
        applyLightboxTransform(false);
    });
}

function lightboxStageMetrics() {
    const r = lb.stage.getBoundingClientRect();
    return { cx: r.left + r.width / 2, cy: r.top + r.height / 2, w: r.width, h: r.height };
}

function applyLightboxTransform(animate) {
    lb.img.style.transition = animate ? 'transform 0.25s cubic-bezier(0.16, 1, 0.3, 1)' : 'none';
    lb.img.style.transform = `translate3d(${lb.tx}px, ${lb.ty}px, 0) scale(${lb.scale})`;
}

// Evita que la imagen ampliada se salga de la pantalla (deja ver siempre sus bordes).
function clampLightboxPan() {
    const m = lightboxStageMetrics();
    const nw = lb.img.naturalWidth || m.w;
    const nh = lb.img.naturalHeight || m.h;
    const fit = Math.min(m.w / nw, m.h / nh);
    const maxX = Math.max(0, (nw * fit * lb.scale - m.w) / 2);
    const maxY = Math.max(0, (nh * fit * lb.scale - m.h) / 2);
    lb.tx = limitar(lb.tx, -maxX, maxX);
    lb.ty = limitar(lb.ty, -maxY, maxY);
}

function resetLightboxView(animate) {
    lb.scale = 1;
    lb.tx = 0;
    lb.ty = 0;
    lb.el.style.backgroundColor = '';
    applyLightboxTransform(animate);
}

// Amplía manteniendo fijo el punto (x, y) de la pantalla bajo el dedo.
function zoomLightboxAt(x, y, nuevaEscala) {
    const m = lightboxStageMetrics();
    const px = ((x - m.cx) - lb.tx) / lb.scale;
    const py = ((y - m.cy) - lb.ty) / lb.scale;
    lb.scale = nuevaEscala;
    lb.tx = (x - m.cx) - px * nuevaEscala;
    lb.ty = (y - m.cy) - py * nuevaEscala;
    clampLightboxPan();
    applyLightboxTransform(true);
}

function handleLightboxTap(x, y) {
    const ahora = Date.now();
    const previo = lb.lastTap;

    if (ahora - previo.time < LIGHTBOX_DOUBLE_TAP_MS && Math.hypot(x - previo.x, y - previo.y) < 30) {
        lb.lastTap = { time: 0, x: 0, y: 0 };
        if (lb.scale > 1.05) {
            resetLightboxView(true);
        } else {
            zoomLightboxAt(x, y, LIGHTBOX_DOUBLE_TAP_SCALE);
        }
    } else {
        lb.lastTap = { time: ahora, x, y };
    }
}

function onLightboxDown(e) {
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    lb.stage.setPointerCapture(e.pointerId);
    lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    if (lb.pointers.size === 2) {
        const [a, b] = [...lb.pointers.values()];
        const m = lightboxStageMetrics();
        lb.pinch = {
            dist: Math.hypot(a.x - b.x, a.y - b.y) || 1,
            scale: lb.scale,
            tx: lb.tx,
            ty: lb.ty,
            mx: (a.x + b.x) / 2 - m.cx,
            my: (a.y + b.y) / 2 - m.cy
        };
        lb.pan = null;
        lb.dragClosing = false;
    } else if (lb.pointers.size === 1) {
        lb.pan = { x: e.clientX, y: e.clientY, tx: lb.tx, ty: lb.ty, moved: false, time: Date.now() };
    }
}

function onLightboxMove(e) {
    if (!lb.pointers.has(e.pointerId)) return;
    lb.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Pellizco: escala según la distancia entre dedos y sigue su punto medio.
    if (lb.pinch && lb.pointers.size >= 2) {
        const [a, b] = [...lb.pointers.values()];
        const m = lightboxStageMetrics();
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        const nueva = limitar(lb.pinch.scale * (dist / lb.pinch.dist), 1, LIGHTBOX_MAX_SCALE);
        const px = (lb.pinch.mx - lb.pinch.tx) / lb.pinch.scale;
        const py = (lb.pinch.my - lb.pinch.ty) / lb.pinch.scale;
        const mx = (a.x + b.x) / 2 - m.cx;
        const my = (a.y + b.y) / 2 - m.cy;

        lb.scale = nueva;
        lb.tx = mx - px * nueva;
        lb.ty = my - py * nueva;
        clampLightboxPan();
        applyLightboxTransform(false);
        return;
    }

    if (!lb.pan) return;

    const dx = e.clientX - lb.pan.x;
    const dy = e.clientY - lb.pan.y;

    if (!lb.pan.moved && Math.hypot(dx, dy) > LIGHTBOX_TAP_SLOP_PX) lb.pan.moved = true;
    if (!lb.pan.moved) return;

    if (lb.scale > 1.01) {
        // Ampliada: paneo libre con un dedo.
        lb.tx = lb.pan.tx + dx;
        lb.ty = lb.pan.ty + dy;
        clampLightboxPan();
        applyLightboxTransform(false);
    } else if (lb.dragClosing || Math.abs(dy) > Math.abs(dx)) {
        // Sin ampliar: arrastre vertical = gesto para cerrar (el fondo se aclara).
        lb.dragClosing = true;
        lb.tx = 0;
        lb.ty = dy;
        const alfa = 0.96 * (1 - Math.min(Math.abs(dy) / (window.innerHeight * 0.7), 0.8));
        lb.el.style.backgroundColor = `rgba(0, 0, 0, ${alfa})`;
        applyLightboxTransform(false);
    }
}

function onLightboxUp(e) {
    if (!lb.pointers.has(e.pointerId)) return;
    lb.pointers.delete(e.pointerId);

    if (lb.pinch && lb.pointers.size < 2) {
        lb.pinch = null;
        if (lb.scale < 1.05) resetLightboxView(true);
        // Si queda un dedo apoyado, sigue haciendo paneo desde donde está.
        const restante = [...lb.pointers.values()][0];
        lb.pan = restante
            ? { x: restante.x, y: restante.y, tx: lb.tx, ty: lb.ty, moved: true, time: 0 }
            : null;
        return;
    }

    if (lb.pointers.size > 0 || !lb.pan) return;

    const pan = lb.pan;
    lb.pan = null;

    if (lb.dragClosing) {
        lb.dragClosing = false;
        if (Math.abs(lb.ty) > LIGHTBOX_CLOSE_DRAG_PX && e.type !== 'pointercancel') {
            closeLightbox();
        } else {
            resetLightboxView(true);
        }
        return;
    }

    if (e.type === 'pointercancel') return;

    if (!pan.moved && Date.now() - pan.time < 350) {
        handleLightboxTap(e.clientX, e.clientY);
    }
}

function openLightbox(src, alt) {
    initLightbox();
    if (!src) return;

    lb.pointers.clear();
    lb.pinch = null;
    lb.pan = null;
    lb.dragClosing = false;
    lb.lastTap = { time: 0, x: 0, y: 0 };

    lb.img.src = src;
    lb.img.alt = alt || '';
    resetLightboxView(false);

    lb.el.classList.add('is-open', 'show-hint');
    lb.el.setAttribute('aria-hidden', 'false');

    clearTimeout(lb.hintTimer);
    lb.hintTimer = setTimeout(() => lb.el.classList.remove('show-hint'), 2800);

    const closeBtn = lb.el.querySelector('#lightbox-close-btn');
    if (closeBtn) closeBtn.focus({ preventScroll: true });
}

export function closeLightbox() {
    if (!lb.el || !lb.el.classList.contains('is-open')) return;

    lb.el.classList.remove('is-open', 'show-hint');
    lb.el.setAttribute('aria-hidden', 'true');
    lb.pointers.clear();
    lb.pinch = null;
    lb.pan = null;
    lb.dragClosing = false;
    clearTimeout(lb.hintTimer);
}
