import os
import json
import re
from bs4 import BeautifulSoup
from typing import List, Dict, Optional

IMAGE_PATH_PREFIX = 'data/img/'

def extract_text_content(element) -> str:
    """Extract clean text content from an element, removing HTML tags."""
    if element is None:
        return ""
    
    # Remove script and style elements
    for script in element(["script", "style"]):
        script.decompose()
    
    # Get text and clean it up
    text = element.get_text()
    # Replace multiple whitespaces with single space
    text = re.sub(r'\s+', ' ', text)
    return text.strip()

def extract_image_info(entry_div) -> Optional[Dict[str, str]]:
    """Extract image information from the timeline entry."""
    img_span = entry_div.find('span', class_='tmlnImg')
    if not img_span:
        return None
    
    img_tag = img_span.find('img')
    if not img_tag:
        return None
    
    src = img_tag.get('src', '')
    if src:
        src = f'{IMAGE_PATH_PREFIX}{os.path.basename(src)}'

    image_info = {
        'src': src,
        'alt': img_tag.get('alt', ''),
        'caption': ''
    }
    
    # Extract caption
    caption_span = img_span.find('span', class_='caption')
    if caption_span:
        image_info['caption'] = extract_text_content(caption_span)
    
    return image_info

def extract_references(entry_div) -> List[str]:
    """Extract citation references from the timeline entry."""
    references = []
    cite_tags = entry_div.find_all('cite')
    
    for cite in cite_tags:
        links = cite.find_all('a')
        for link in links:
            href = link.get('href', '')
            text = extract_text_content(link)
            if href and text:
                references.append(f"{text} - {href}")
    
    return references

def extract_tags(entry_div, tag_type: str) -> List[str]:
    """Extract entity or category tags from the timeline entry."""
    tags = []
    
    # Find the div with class 't' that contains the tags
    tags_div = entry_div.find('div', class_='t')
    if not tags_div:
        return tags
    
    # Look for the specific tag type
    if tag_type == 'entity':
        tag_label = 'Entity Tags:'
    elif tag_type == 'category':
        tag_label = 'Category Tags:'
    elif tag_type == 'timeline':
        tag_label = 'Timeline Tags:'
    else:
        return tags
    
    # Find the paragraph containing the tag type
    for p in tags_div.find_all('p'):
        p_text = extract_text_content(p)
        if tag_label in p_text:
            # Extract all links in this paragraph
            links = p.find_all('a')
            for link in links:
                tag_text = extract_text_content(link)
                if tag_text:
                    tags.append(tag_text)
            break
    
    return tags

def extract_body_content(entry_div) -> str:
    """Extract the main body content of the timeline entry."""
    # Find the main paragraph with the content
    # It's usually the first <p> tag after the title
    main_p = entry_div.find('p')
    if not main_p:
        return ""
    
    # Clone the paragraph to avoid modifying the original
    p_copy = BeautifulSoup(str(main_p), 'html.parser').find('p')
    
    # Remove the image span if it exists
    img_span = p_copy.find('span', class_='tmlnImg')
    if img_span:
        img_span.decompose()
    
    # Remove cite tags
    for cite in p_copy.find_all('cite'):
        cite.decompose()
    
    return extract_text_content(p_copy)

def parse_timeline_entry(entry_div) -> Dict:
    """Parse a single timeline entry and return a dictionary with the extracted data."""
    
    # Extract entry ID from the anchor name
    anchor = entry_div.find('a', attrs={'name': True})
    entry_id = anchor.get('name', '') if anchor else ''
    
    # Extract title from the iT div
    title_div = entry_div.find('div', class_='iT')
    title = ''
    if title_div:
        h2 = title_div.find('h2')
        if h2:
            title_link = h2.find('a')
            if title_link:
                title = extract_text_content(title_link)
    
    # Extract image information
    image_info = extract_image_info(entry_div)
    
    # Extract body content
    body = extract_body_content(entry_div)
    
    # Extract references
    references = extract_references(entry_div)
    
    # Extract entity and category tags
    entity_tags = extract_tags(entry_div, 'entity')
    category_tags = extract_tags(entry_div, 'category')
    timeline_tags = extract_tags(entry_div, 'timeline')  
    
    return {
        'id': entry_id,
        'title': title,
        'image': image_info,
        'body': body,
        'references': references,
        'entity_tags': entity_tags,
        'category_tags': category_tags,
        'timeline_tags': timeline_tags
    }

def parse_html_file(file_path: str) -> List[Dict]:
    """Parse a single HTML file and return a list of timeline entries."""
    print(f"Parsing {file_path}...")
    
    try:
        with open(file_path, 'r', encoding='utf-8') as file:
            content = file.read()
    except FileNotFoundError:
        print(f"File not found: {file_path}")
        return []
    except Exception as e:
        print(f"Error reading file {file_path}: {e}")
        return []
    
    soup = BeautifulSoup(content, 'html.parser')
    
    # Find the timeline entries container
    timeline_entries = soup.find('div', id='timelineEntries')
    if not timeline_entries:
        print(f"No timeline entries found in {file_path}")
        return []
    
    # Find all entry divs
    entry_divs = timeline_entries.find_all('div', class_='i')
    
    entries = []
    for entry_div in entry_divs:
        try:
            entry_data = parse_timeline_entry(entry_div)
            if entry_data['id']:  # Only add entries with valid IDs
                entries.append(entry_data)
        except Exception as e:
            print(f"Error parsing entry in {file_path}: {e}")
            continue
    
    print(f"Found {len(entries)} entries in {file_path}")
    return entries

def deduplicate_entries(entries: List[Dict]) -> List[Dict]:
    """Merge entries that share the same id (repeated across paginated pages)."""
    merged: Dict[str, Dict] = {}
    order: List[str] = []

    for entry in entries:
        key = entry['id']
        if key not in merged:
            merged[key] = entry
            order.append(key)
            continue

        current = merged[key]
        # Keep the longest body
        if len(entry.get('body', '')) > len(current.get('body', '')):
            current['body'] = entry['body']
        # Keep the first non-empty image
        if not current.get('image') and entry.get('image'):
            current['image'] = entry['image']
        # Union list fields preserving order
        for field in ('references', 'entity_tags', 'category_tags', 'timeline_tags'):
            values = current.get(field, [])
            for item in entry.get(field, []):
                if item not in values:
                    values.append(item)
            current[field] = values

    return [merged[key] for key in order]

def main():
    """Main function to parse all HTML files and create the JSON output."""
    base_dir = os.path.dirname(os.path.abspath(__file__))
    html_dir = os.path.join(base_dir, 'html')
    output_file = os.path.join(base_dir, 'timeline_data.json')
    
    all_entries = []
    
    # Generate file paths for all timeline files
    for start_pos in range(0, 7400, 100):  # 0 to 7300 in steps of 100
        filename = f'911_timeline_startpos_{start_pos}.html'
        file_path = os.path.join(html_dir, filename)
        
        if os.path.exists(file_path):
            entries = parse_html_file(file_path)
            all_entries.extend(entries)
        else:
            print(f"File not found: {file_path}")
    
    # Merge entries duplicated across page boundaries
    before = len(all_entries)
    all_entries = deduplicate_entries(all_entries)
    print(f"\nRemoved {before - len(all_entries)} duplicate entries")

    # Save to JSON file
    try:
        with open(output_file, 'w', encoding='utf-8') as f:
            json.dump(all_entries, f, indent=2, ensure_ascii=False)
        
        print(f"\nSuccessfully parsed {len(all_entries)} total entries")
        print(f"Data saved to {output_file}")
        
    except Exception as e:
        print(f"Error saving JSON file: {e}")

if __name__ == "__main__":
    main()
