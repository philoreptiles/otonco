/**
 * src/components/common/card/card.js
 * ---------------------------------------------------------------------
 * CAMBIO DE SEGURIDAD (ver src/utils/security.js para el detalle):
 * Antes, `especie`, `genetica`, `sexo`, `estatus` e `imagen_url` se
 * insertaban en `innerHTML` sin escapar. Cualquier registro con esos
 * campos manipulados (ej. `especie = "<img src=x onerror=alert(1)>"`)
 * habria ejecutado codigo arbitrario en el navegador de cada visitante
 * del catalogo publico. Ahora todo pasa por `escapeHTML` /
 * `safeImageUrl` antes de insertarse.
 */
import { escapeHTML, safeImageUrl } from '../../../utils/security.js';
import { iconMarkup } from '../../../utils/icons.js';

// Ícono por estatus -- puramente visual, no cambia el semáforo de
// colores fijo (--status-disponible/--status-vendido) definido en
// main.css, solo le suma una forma reconocible de un vistazo (útil
// también para quien tiene dificultad para distinguir rojo/verde).
const ICON_BY_STATUS = {
    disponible: 'checkCircle',
    apartado: 'clock',
    vendido: 'xCircle',
    holdback: 'lock',
};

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

export function createCardElement(ejemplar) {
    const card = document.createElement('article');
    card.className = 'card';
    card.dataset.id = ejemplar.id;

    const precioFormat = new Intl.NumberFormat('es-MX', {
        style: 'currency',
        currency: 'MXN',
        minimumFractionDigits: 2
    }).format(ejemplar.precio || 0);

    const anio = ejemplar.nacimiento ? String(ejemplar.nacimiento).substring(0, 4) : 'N/A';
    const estatus = ejemplar.estatus || 'Disponible';
    const statusClass = `status-${estatus.toLowerCase().replace(/\s+/g, '-')}`;

    const especie = escapeHTML(ejemplar.especie || 'Reptil');
    const genetica = escapeHTML(ejemplar.genetica || 'Nominal');
    const sexo = escapeHTML(ejemplar.sexo || 'Sin sexar');
    // El símbolo va DESPUÉS de la palabra ("Macho ♂ • 2026"), en un <span>
    // aparte y aria-hidden para no alterar lo que lee un lector de pantalla.
    const genero = infoGenero(ejemplar.sexo);
    const sexoHtml = genero
        ? `${sexo}<span class="gender-symbol ${genero.clase}" aria-hidden="true">${genero.simbolo}</span>`
        : sexo;
    const imagenUrl = safeImageUrl(ejemplar.imagen_url);

    const iconoEstatus = iconMarkup(ICON_BY_STATUS[estatus.toLowerCase()] || 'checkCircle', 'status-icon');

    card.innerHTML = `
        <div class="card-image-wrapper">
            <span class="status-badge ${escapeHTML(statusClass)}">${iconoEstatus}${escapeHTML(estatus)}</span>
            <img src="${imagenUrl}" alt="${especie}" class="card-image" loading="lazy" />
        </div>
        <div class="card-content">
            <span class="card-species">${especie}</span>
            <h3 class="card-genetics">${genetica}</h3>
            <p class="card-details">${sexoHtml} • ${escapeHTML(anio)}</p>
            <p class="card-price">${precioFormat}</p>
        </div>
    `;

    return card;
}
