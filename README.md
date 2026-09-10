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
├── timeline_data.json       # datos parseados (derivado)
└── event_dates.json         # fechas por id: start/end, precisión, relación, hora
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
python data/extract_dates.py    # regenera data/event_dates.json desde los títulos
```

## Fechas (`event_dates.json`)

Mapa `id -> {date_start, date_end, date_precision, date_relation, time_start, date_text, date_confidence}`,
extraído de los títulos sin LLM. `date_precision` es `day | month | year | decade` y `date_relation`
es `exact | between | before | after | circa`. Las entradas sin fecha en el título se rellenan desde
sus vecinos cronológicos y llevan `date_inferred: true` (confianza baja).
