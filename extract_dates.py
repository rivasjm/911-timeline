import ollama
import json
import re
import time
from datetime import datetime, timedelta
from dateutil import parser
from typing import Dict, Optional

class EventTimeExtractor:
    def __init__(self, model_name: str = "llama3.1:8b"):
        self.model_name = model_name
        
    def create_prompt(self, event_line: str) -> str:
        """Crea el prompt para el LLM"""
        return f"""Extract the start and end datetime from this 9/11 timeline event.
Events can occur on any date from 1958 onwards. Extract the exact date if mentioned, otherwise infer it from context.

Event: {event_line}

Return ONLY a JSON object with this exact format:
{{
    "start_datetime": "YYYY-MM-DD HH:MM:SS",
    "end_datetime": "YYYY-MM-DD HH:MM:SS",
    "is_instant": true/false
}}

Rules:
- If it's a single moment (e.g., "9:48 a.m."), start_datetime = end_datetime and is_instant = true
- If it's a range (e.g., "9:48 a.m.-9:50 a.m."), extract both datetimes and is_instant = false
- Use format: YYYY-MM-DD HH:MM:SS (24-hour format)
- Extract the full date (year, month, day) from the event text
- If only time is mentioned without a date, try to infer the date from context (commonly September 11, 2001 for attack events)
- If time is approximate (e.g., "Shortly After 9:37 a.m."), use the reference time
- If range uses parentheses (e.g., "(9:48 a.m.)"), treat as instant

JSON only, no explanation:"""

    def extract_times(self, event_line: str) -> Optional[Dict]:
        """Extrae los tiempos usando el LLM"""
        try:
            prompt = self.create_prompt(event_line)
            
            response = ollama.chat(
                model=self.model_name,
                messages=[{
                    'role': 'user',
                    'content': prompt
                }],
                options={
                    'temperature': 0.1,  # Baja temperatura para respuestas consistentes
                    'top_p': 0.9
                }
            )
            
            # Extraer el JSON de la respuesta
            content = response['message']['content'].strip()
            
            # Limpiar markdown si existe
            content = re.sub(r'^```json\s*', '', content)
            content = re.sub(r'\s*```$', '', content)
            
            result = json.loads(content)
            
            return {
                'original': event_line,
                'start_datetime': result['start_datetime'],
                'end_datetime': result['end_datetime'],
                'is_instant': result['is_instant']
            }
            
        except Exception as e:
            print(f"Error procesando: {event_line[:80]}...")
            print(f"Error: {str(e)}")
            return None
    
    def process_file(self, input_file: str, output_file: str):
        """Procesa el archivo completo"""
        results = []
        
        with open(input_file, 'r', encoding='utf-8') as f:
            lines = [line.strip() for line in f if line.strip()]
        
        total = len(lines)
        print(f"Procesando {total} eventos...")
        
        start_time = time.time()
        
        for i, line in enumerate(lines, 1):
            print(f"\n[{i}/{total}] Procesando: {line[:60]}...")
            
            result = self.extract_times(line)
            if result:
                results.append(result)
                # Mostrar el rango de fechas inferido
                start = result['start_datetime']
                end = result['end_datetime']
                if result['is_instant']:
                    print(f"  ⏱️  Momento: {start}")
                else:
                    print(f"  📅 Rango: {start} → {end}")
            else:
                print(f"  ❌ No se pudo extraer información de tiempo")
            
            # Calcular y mostrar tiempo estimado restante
            elapsed_time = time.time() - start_time
            avg_time_per_event = elapsed_time / i
            remaining_events = total - i
            estimated_remaining = avg_time_per_event * remaining_events
            
            eta = timedelta(seconds=int(estimated_remaining))
            print(f"  ⏳ Tiempo estimado restante: {eta}")
            
            # Guardar progreso cada 10 líneas
            if i % 10 == 0:
                self._save_results(results, output_file)
        
        # Guardar resultados finales
        self._save_results(results, output_file)
        
        total_time = timedelta(seconds=int(time.time() - start_time))
        print(f"\n✓ Completado en {total_time}. Resultados guardados en {output_file}")
        
        return results
    
    def _save_results(self, results: list, output_file: str):
        """Guarda resultados en JSON"""
        with open(output_file, 'w', encoding='utf-8') as f:
            json.dump(results, f, indent=2, ensure_ascii=False)


def main():
    extractor = EventTimeExtractor()
    
    # Procesar archivo
    extractor.process_file(
        input_file='titles_only.txt',
        output_file='event_times.json'
    )


if __name__ == "__main__":
    main()