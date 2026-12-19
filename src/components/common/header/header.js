/**
 * src/components/common/header/header.js
 * CAMBIO: el nombre de marca, el folio SEMARNAT y el numero de WhatsApp
 * ahora vienen de src/site-config.js en vez de estar escritos aqui, para
 * que cambiarlos entre criadores no requiera tocar este componente.
 *
 * CAMBIO (logo): el texto de marca y el subtitulo legal se sustituyeron
 * por el logo PNG (./img/otonco.png). Sus estilos viven en header.css
 * (.logo-link / .logo-img).
 *
 * CAMBIO (texto): se agrega "Otonco" a la derecha del logo
 * (.logo-text), dentro del mismo enlace.
 *
 * CAMBIO (navegación): se quita el botón "Nosotros"; "Ejemplares" pasa a
 * ser "Ir a la página" y, igual que el logo, apunta a https://otoncoboas.com/
 */
import { siteConfig } from '../../../site-config.js';

const SITE_URL = 'https://otoncoboas.com/';

export async function renderHeader(containerId) {
    const container = document.getElementById(containerId);
    if (!container) return;

    container.innerHTML = `
        <header class="site-header">
            <div class="header-container">
                <a href="${SITE_URL}" class="logo-link" aria-label="Otonco PIMVS">
                    <img src="./img/otonco.png" alt="Otonco" class="logo-img">
                    <span class="logo-text">Otonco</span>
                </a>
                <nav class="header-nav">
                    <a href="${SITE_URL}" class="nav-btn">Ir a la página</a>
                    <a href="https://wa.me/${siteConfig.whatsappNumber}" target="_blank" rel="noopener noreferrer" class="whatsapp-btn">
                        <span>WhatsApp</span>
                    </a>
                </nav>
            </div>
        </header>
    `;
}