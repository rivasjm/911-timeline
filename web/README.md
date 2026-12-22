# 911 Timeline — visualización web

Visualización estática, en español, de la cronología del 11-S y sus antecedentes
de History Commons (7.356 eventos). Sin backend, sin CDN obligatorio, sin
trackers y con rutas relativas para publicarse en
<https://rivasjm.github.io/911-timeline/>.

## Qué incluye

- **Timeline cronológica** agrupada por año, mes y día, con carga incremental
  (bloques de 24/60 eventos por año mediante `IntersectionObserver`), navegación
  rápida por año, expandir/contraer años y agrupación legible del pico de
  septiembre de 2001.
- **Buscador full-text en cliente** sobre títulos y cuerpos (inglés original),
  con índice invertido precomputado, prefijos, sin sensibilidad a acentos ni
  mayúsculas, *debounce*, resaltado de coincidencias y atajo de teclado `/`.
- **Filtros combinables**: rango de fechas, precisión (`day/month/year/decade`),
  relación (`exact/between/before/after/circa`), timeline, categoría, entidad,
  fuente (dominio original), solo con imagen y solo con hora. Todo el estado se
  refleja en la URL para compartir vistas (`?q=…&from=…&to=…&precision=…`).
- **Detalle de evento** en diálogo accesible: título, fecha normalizada en
  español, `date_text` original, badges de precisión/relación/confianza,
  indicador de fecha inferida, cuerpo completo con resaltado, imagen + caption
  (o marcador si falta el archivo), tags clicables, referencias enlazadas,
  anterior/siguiente dentro del conjunto filtrado y enlace permanente
  (`?event=id…`).
- **Estadísticas** actualizadas con la vista filtrada: totales, histograma por
  año y por mes clicables como filtro, distribución de precisión y relación,
  top de entidades, categorías, timelines y dominios de fuentes.
- **Explorador de entidades**: buscador de las 5.706 entidades, eventos de cada
  entidad, categorías principales y entidades relacionadas por eventos
  compartidos (co-ocurrencia), con acceso directo a filtrar la cronología.
- **Extras**: evento aleatorio de la vista actual, exportación de resultados
  filtrados a JSON y CSV, botón de modo claro/oscuro persistido en
  `localStorage`, página/diálogo «Acerca de y metodología» con enlace al
  repositorio.
- **Accesibilidad**: HTML semántico, foco visible, enlace de salto, diálogos
  nativos con cierre por `Esc`, textos alternativos, `aria-live` para contadores,
  `prefers-reduced-motion` y contraste alto en ambos temas.

## Estructura

```
web/
├── index.html              # interfaz (español)
├── assets/
│   ├── app.js              # lógica cliente (vanilla JS, sin build)
│   ├── style.css           # estilos claros/oscuros, responsive
│   └── favicon.svg
├── .nojekyll               # Pages sirve los ficheros tal cual
├── data/                   # generado por data/build_web_data.py
│   ├── index.json          # índice ligero (3,3 MB; ~1,1 MB gzip)
│   ├── shards/0..24.json   # cuerpos, referencias e imágenes bajo demanda
│   ├── search-index.json   # índice invertido (términos + postings varint+base64)
│   ├── indices.json        # entidad/categoría/timeline/dominio -> eventos
│   ├── stats.json          # agregados del conjunto completo
│   ├── manifest.json       # resumen del build
│   └── img/                # copia de data/img (ignorada en git, se genera en el build)
└── README.md
```

`web/data/` (excepto `img/`) se versiona para poder previsualizar la web
directamente; `web/data/img/` está en `.gitignore` y se copia en cada build
(local y GitHub Actions) para no duplicar los ~63 MB de imágenes en git.

## Pipeline de datos

Script: `data/build_web_data.py` (Python 3.9+, **solo biblioteca estándar**).
Lee `data/timeline_data.json` y `data/event_dates.json` sin modificarlos y
escribe en `web/data/`:

1. **`index.json`**: por evento, array compacto con
   `[id, título, inicio, fin, precisión, relación, hora, date_text, confianza,
   inferida, extracto, imagen, imagen_disponible, entidades[], categorías[],
   timelines[], dominios[], shard]`.
   Las fechas se normalizan al periodo declarado por su precisión (día, mes,
   año o década) para que los filtros y el histograma sean coherentes.
   Diccionarios de entidades/categorías/timelines/dominios y rutas de shards.
2. **`shards/*.json`**: bloques cronológicos de 300 eventos con cuerpo completo,
   referencias e imagen (src, alt, caption, disponible), para carga bajo demanda
   al abrir un detalle.
3. **`search-index.json`**: índice invertido de títulos + cuerpos, términos
   ordenados y postings con delta-varint + base64; soporta prefijos y AND.
4. **`indices.json`**: índices inversos entidad/categoría/timeline/dominio →
   índices de eventos (explorador y relacionados).
5. **`stats.json`**: totales, precisión, relación, años, meses (solo eventos con
   precisión de día/mes), top entidades/categorías/timelines y dominios
   originales de las fuentes (se desenvuelven las URLs de Internet Archive,
   incluidas las anidadas).
6. **`manifest.json`**: resumen y lista de imágenes referenciadas sin archivo
   (11 en la fuente original).
7. **`img/`**: copia de las imágenes existentes referenciadas. Las imágenes
   originales ya tienen tamaño web (mediana ~25 KB, máx. ~190 KB), así que se
   copian tal cual; la web usa `loading="lazy"` y las muestra bajo demanda.
   Si un archivo falta (11 casos), se muestra un marcador «Imagen no
   disponible» tanto en tarjeta como en detalle, y `onerror` cubre cualquier
   fallo inesperado.

Regenerar desde cero:

```bash
python3 data/build_web_data.py
# opciones: --no-images (solo JSON), --out OTRA_CARPETA
```

Ejecutar en local:

```bash
python3 -m http.server 8000 --directory web
# http://localhost:8000/
```

Probar bajo subruta tipo GitHub Pages:

```bash
mkdir -p /tmp/site && ln -sfn "$PWD/web" /tmp/site/911-timeline
python3 -m http.server 8000 --directory /tmp/site
# http://localhost:8000/911-timeline/
```

## Detalles de implementación

- **Fechas**: `date_start`/`date_end` se almacenan normalizados al periodo
  (`YYYY-MM-DD`); el rango de fechas filtra por fecha de inicio normalizada.
  Los eventos con precisión de año/década se agrupan en «Durante el año» y no se
  asignan arbitrariamente a enero; el histograma mensual solo cuenta eventos con
  precisión de día o mes (se indica en la interfaz).
- **Búsqueda**: la consulta se trocea en tokens alfanuméricos (≥2 letras o
  dígitos), plegando acentos; cada token casa por prefijo con el vocabulario y
  se interseca (AND) con los demás. El índice se carga perezosamente al enfocar
  o usar el buscador (o al abrir una URL con `q=`). El orden de resultados en la
  cronología es cronológico; el resaltado se aplica en títulos, extractos y
  cuerpo del detalle.
- **URL**: parámetros `q`, `from`, `to`, `precision`, `relation`, `timeline`,
  `category`, `entity`, `domain`, `image`, `time`, `event`. Se usa
  `history.replaceState` para filtros/búsqueda y `pushState` al abrir detalle;
  `popstate` restaura la vista.
- **Rendimiento**: el índice inicial son 3,3 MB sin comprimir / ~1,1 MB gzip;
  las tarjetas se renderizan por lotes y los shards se cargan solo al abrir un
  evento; las imágenes tienen `loading="lazy"` y `decoding="async"`. La vista
  sin filtros renderiza ~730 tarjetas iniciales y amplía cada año al hacer
  scroll.
- **Exportación**: JSON y CSV (UTF-8 con BOM) con los metadatos y extracto de los
  eventos filtrados (no incluyen los cuerpos completos para mantener el archivo
  ligero); incluye filtros activos en el JSON.

## Despliegue en GitHub Pages

El workflow `.github/workflows/pages.yml`:

1. Hace checkout de `main`.
2. Configura Python 3.12 (sin dependencias externas).
3. Ejecuta `python data/build_web_data.py` (genera JSON + copia imágenes).
4. Valida integridad de índice, shards, búsqueda, índices e imágenes copiadas.
5. Sube `web/` como artefacto de Pages y despliega con `actions/deploy-pages`.

**Activación manual (si no está ya activo)**: en GitHub, ir a
**Settings → Pages → Build and deployment → Source: GitHub Actions** y lanzar
el workflow `Deploy web to GitHub Pages` (o hacer push a `main`). URL esperada:
<https://rivasjm.github.io/911-timeline/>.

## Verificación realizada

- Pipeline ejecutado desde cero; comprobado que los 7.356 eventos tienen fecha,
  los 25 shards cubren exactamente los mismos ids y el índice de búsqueda tiene
  los 7.356 documentos.
- Servido localmente bajo la subruta `/911-timeline/` con `http.server` y
  probado con Chromium headless (Playwright): carga sin errores de consola ni
  peticiones 404; búsqueda (`pentagon`), resaltado, detalle, anterior/siguiente,
  fallback de imagen ausente, filtros por año/mes/precisión/hora, URL
  compartible, atajo `/`, explorador de entidades, diálogo «Acerca de», modo
  oscuro y viewport móvil sin desbordamiento horizontal.
- 11 imágenes referenciadas no existen en `data/img/`; se verificó el marcador
  de fallback en detalle y el filtro «solo con imagen» excluye las ausentes.

## Limitaciones y créditos

Contenido original en inglés de History Commons, recuperado vía Internet
Archive; proyecto divulgativo sin ánimo de lucro. La normalización de fechas es
heurística y puede fallar en expresiones ambiguas. Código y datos:
<https://github.com/rivasjm/911-timeline>.
