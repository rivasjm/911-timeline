# 911 Timeline

Rescate y nueva visualización de los datos de la cronología del 11-S de
[History Commons](http://www.historycommons.org/timeline.jsp?timeline=complete_911_timeline),
recuperados vía Internet Archive.

## Estructura

```
data/
├── html/                    # páginas de la timeline de Archive (fuente)
├── img/                     # imágenes descargadas
├── fetch_data.py            # descarga las páginas y sus imágenes
├── parse_timeline.py        # parsea el HTML y genera timeline_data.json
├── extract_dates.py         # normaliza fechas de los títulos -> event_dates.json
├── build_web_data.py        # genera web/data/ (índice, shards, búsqueda, stats)
├── timeline_data.json       # datos parseados (derivado)
└── event_dates.json         # fechas por id: start/end, precisión, relación, hora
web/                         # visualización estática (HTML/CSS/JS) + datos generados
├── index.html
├── assets/                  # CSS, JS, favicon
├── data/                    # generado por build_web_data.py (img/ se ignora en git)
└── README.md                # documentación de la web
.github/workflows/pages.yml  # build + despliegue en GitHub Pages
```

## Setup

```bash
uv pip install -r requirements.txt   # solo necesario para re-scrapear/parsear la fuente
source .venv/bin/activate
```

El pipeline web (`build_web_data.py`) y la visualización no necesitan dependencias:
solo Python 3.9+ y un navegador.

## Pipeline

```bash
python data/fetch_data.py       # re-scrapea data/html y data/img (opcional, usa Internet Archive)
python data/parse_timeline.py   # regenera data/timeline_data.json desde data/html
python data/extract_dates.py    # regenera data/event_dates.json desde los títulos
python data/build_web_data.py   # genera web/data/ y copia las imágenes para la web
```

## Web

```bash
python3 data/build_web_data.py
python3 -m http.server 8000 --directory web
# abrir http://localhost:8000/
```

Para probar la subruta de GitHub Pages (`/911-timeline/`), sirve una carpeta que
contenga un enlace `911-timeline -> web/` y abre
`http://localhost:8000/911-timeline/`.

La web es 100 % estática (sin backend, sin CDN, sin trackers), en español, con
timeline interactiva, búsqueda full-text en cliente, filtros combinables
reflejados en la URL, detalle con anteriores/siguientes, estadísticas,
explorador de entidades, exportación JSON/CSV, modo claro/oscuro y
accesibilidad. Más detalles en [`web/README.md`](web/README.md).

### GitHub Pages

El workflow `.github/workflows/pages.yml` ejecuta `data/build_web_data.py` y
publica `web/` como artefacto de Pages en cada push a `main`. Si es la primera
vez, activa en GitHub: **Settings → Pages → Build and deployment → Source:
GitHub Actions** y vuelve a lanzar el workflow (o haz un push a `main`). La URL
esperada es <https://rivasjm.github.io/911-timeline/>. Las rutas son relativas,
por lo que funciona bajo esa subruta.

## Fechas (`event_dates.json`)

Mapa `id -> {date_start, date_end, date_precision, date_relation, time_start, date_text, date_confidence}`,
extraído de los títulos sin LLM. `date_precision` es `day | month | year | decade` y `date_relation`
es `exact | between | before | after | circa`. Las entradas sin fecha en el título se rellenan desde
sus vecinos cronológicos y llevan `date_inferred: true` (confianza baja).
