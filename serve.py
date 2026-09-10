#!/usr/bin/env python3
"""
Script para optimizar y servir los datos del timeline
Crea versiones optimizadas del JSON para mejor rendimiento web
"""

import json
import os
import gzip
from http.server import HTTPServer, SimpleHTTPRequestHandler
import threading
import webbrowser
from pathlib import Path

class OptimizedJSONHandler(SimpleHTTPRequestHandler):
    def do_GET(self):
        if self.path == '/timeline_data.json':
            # Servir versión comprimida si existe
            if os.path.exists('timeline_data.json.gz'):
                self.send_response(200)
                self.send_header('Content-Type', 'application/json')
                self.send_header('Content-Encoding', 'gzip')
                self.end_headers()
                
                with open('timeline_data.json.gz', 'rb') as f:
                    self.wfile.write(f.read())
                return
        
        # Comportamiento normal para otros archivos
        super().do_GET()

def optimize_json():
    """Optimiza el JSON para web"""
    print("🔧 Optimizando datos...")
    
    try:
        # Cargar datos originales
        with open('timeline_data.json', 'r', encoding='utf-8') as f:
            data = json.load(f)
        
        print(f"📊 Eventos originales: {len(data)}")
        
        # Crear versión comprimida
        optimized_data = []
        for event in data:
            # Mantener solo campos esenciales para la vista inicial
            optimized_event = {
                'id': event.get('id', ''),
                'title': event.get('title', ''),
                'body': event.get('body', ''),
                'image': event.get('image', {}),
                'category_tags': event.get('category_tags', []),
                'entity_tags': event.get('entity_tags', []),
                'references': event.get('references', [])
            }
            optimized_data.append(optimized_event)
        
        # Guardar versión optimizada
        with open('timeline_data_optimized.json', 'w', encoding='utf-8') as f:
            json.dump(optimized_data, f, separators=(',', ':'), ensure_ascii=False)
        
        # Crear versión comprimida con gzip
        with open('timeline_data.json', 'rb') as f_in:
            with gzip.open('timeline_data.json.gz', 'wb') as f_out:
                f_out.write(f_in.read())
        
        # Estadísticas
        original_size = os.path.getsize('timeline_data.json')
        compressed_size = os.path.getsize('timeline_data.json.gz')
        
        print(f"📦 Tamaño original: {original_size / 1024 / 1024:.1f} MB")
        print(f"🗜️  Tamaño comprimido: {compressed_size / 1024 / 1024:.1f} MB")
        print(f"💾 Reducción: {100 - (compressed_size / original_size * 100):.1f}%")
        
    except FileNotFoundError:
        print("⚠️  timeline_data.json no encontrado, usando datos de muestra")
    except Exception as e:
        print(f"❌ Error optimizando: {e}")

def create_chunks():
    """Divide el JSON en chunks por décadas para carga progresiva"""
    print("📂 Creando chunks por décadas...")
    
    try:
        with open('timeline_data.json', 'r', encoding='utf-8') as f:
            data = json.load(f)
        
        # Agrupar por décadas
        decades = {}
        for event in data:
            # Extraer año del título
            title = event.get('title', '')
            year_match = None
            import re
            year_match = re.search(r'\b(19|20)\d{2}\b', title)
            
            if year_match:
                year = int(year_match.group())
                decade = (year // 10) * 10
                
                if decade not in decades:
                    decades[decade] = []
                decades[decade].append(event)
        
        # Crear directorio para chunks
        chunks_dir = Path('chunks')
        chunks_dir.mkdir(exist_ok=True)
        
        # Guardar cada década en un archivo separado
        for decade, events in decades.items():
            filename = chunks_dir / f'timeline_{decade}s.json'
            with open(filename, 'w', encoding='utf-8') as f:
                json.dump(events, f, separators=(',', ':'), ensure_ascii=False)
            print(f"📅 {decade}s: {len(events)} eventos")
        
        # Crear índice de chunks
        chunk_index = {
            'chunks': [
                {
                    'decade': decade,
                    'file': f'chunks/timeline_{decade}s.json',
                    'count': len(events)
                }
                for decade, events in sorted(decades.items())
            ]
        }
        
        with open('chunk_index.json', 'w', encoding='utf-8') as f:
            json.dump(chunk_index, f, indent=2, ensure_ascii=False)
        
        print(f"✅ Creados {len(decades)} chunks")
        
    except Exception as e:
        print(f"❌ Error creando chunks: {e}")

def start_server(port=8000):
    """Inicia servidor HTTP local"""
    try:
        server = HTTPServer(('localhost', port), OptimizedJSONHandler)
        print(f"🌐 Servidor iniciado en http://localhost:{port}")
        
        # Abrir navegador automáticamente
        def open_browser():
            webbrowser.open(f'http://localhost:{port}')
        
        timer = threading.Timer(1.0, open_browser)
        timer.start()
        
        server.serve_forever()
        
    except KeyboardInterrupt:
        print("\n👋 Servidor detenido")
    except Exception as e:
        print(f"❌ Error del servidor: {e}")

if __name__ == '__main__':
    print("🚀 Timeline 9/11 - Optimizador y Servidor")
    print("=" * 50)
    
    # Optimizar datos si existen
    if os.path.exists('timeline_data.json'):
        optimize_json()
        create_chunks()
    else:
        print("⚠️  timeline_data.json no encontrado")
        print("📝 La aplicación usará timeline_data_sample.json")
    
    print("\n🌐 Iniciando servidor...")
    start_server()