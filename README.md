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
└── timeline_data.json       # datos parseados (derivado)
web/                         # visualización
```

## Setup

```bash
uv pip install -r requirements.txt
source .venv/bin/activate
```

## Pipeline

```bash
python data/fetch_data.py       # re-scrapea data/html y data/img (opcional, usa Internet Archive)
python data/parse_timeline.py   # regenera data/timeline_data.json desde data/html
```
