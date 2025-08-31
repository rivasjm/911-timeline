import requests
from bs4 import BeautifulSoup
import os
from urllib.parse import urljoin, urlparse
import time
import glob

def download_with_retry(url, max_retries=10, cooldown_time=240):
    """Download URL with retry logic and cooldown on server refusal"""
    for attempt in range(max_retries):
        try:
            response = requests.get(url, timeout=10)
            response.raise_for_status()
            return response
        except requests.exceptions.ConnectionError as e:
            print(f"Connection refused. Waiting {cooldown_time} seconds before retry {attempt + 1}/{max_retries}...")
            time.sleep(cooldown_time)
        except requests.exceptions.HTTPError as e:
            if response.status_code in [429, 503, 504]:  # Rate limit or server errors
                print(f"Server error {response.status_code}. Waiting {cooldown_time} seconds before retry {attempt + 1}/{max_retries}...")
                time.sleep(cooldown_time)
            else:
                raise
        except Exception as e:
            print(f"Request failed: {e}")
            if attempt < max_retries - 1:
                print(f"Waiting {cooldown_time} seconds before retry {attempt + 1}/{max_retries}...")
                time.sleep(cooldown_time)
            else:
                raise
    
    raise Exception(f"Failed to download after {max_retries} attempts")

def download_page_with_images(root_folder):
    os.chdir(root_folder)
    base_url = "https://web.archive.org/web/20210918023722/http://www.historycommons.org/timeline.jsp?timeline=complete_911_timeline"
    
    # Create directories
    os.makedirs("images", exist_ok=True)
    
    # Check for existing HTML files to skip
    existing_html_files = set()
    for html_file in glob.glob("911_timeline_startpos_*.html"):
        # Extract startpos from filename
        try:
            startpos = int(html_file.split("_")[-1].split(".")[0])
            existing_html_files.add(startpos)
        except ValueError:
            continue
    
    # Build dictionary of already downloaded images from filesystem
    downloaded_images = {}
    if os.path.exists("images"):
        for img_file in os.listdir("images"):
            img_path = os.path.join("images", img_file)
            if os.path.isfile(img_path):
                # We'll map URLs to local paths as we encounter them
                pass
    
    image_counter = len([f for f in os.listdir("images") if os.path.isfile(os.path.join("images", f))]) if os.path.exists("images") else 0
    
    # Generate page numbers from 0 to 7300 in increments of 100
    page_numbers = list(range(0, 7301, 100))
    
    for i, startpos in enumerate(page_numbers, 1):
        # Generate URL
        if startpos == 0:
            url = base_url
        else:
            url = f"{base_url}&startpos={startpos}"
        
        # Check if HTML file already exists
        if startpos in existing_html_files:
            print(f"HTML file for page {i}/{len(page_numbers)} (startpos={startpos}) already exists - checking images...")
            
            # Load existing HTML to check images
            filename = f"911_timeline_startpos_{startpos}.html"
            try:
                with open(filename, 'r', encoding='utf-8') as f:
                    soup = BeautifulSoup(f.read(), 'html.parser')
                
                # Find all images in existing HTML
                img_tags = soup.find_all('img')
                print(f"Found {len(img_tags)} images to verify")
                
                html_modified = False
                
                for j, img in enumerate(img_tags):
                    src = img.get('src')
                    if not src:
                        continue
                    
                    # If src is already a local path, check if file exists
                    if src.startswith('images/'):
                        if not os.path.exists(src) or os.path.getsize(src) == 0:
                            # Need to re-download this image
                            img_url = urljoin(url, src.replace('images/', ''))
                            
                            try:
                                print(f"  Re-downloading missing image {j+1}/{len(img_tags)}: {os.path.basename(src)}")
                                time.sleep(1)
                                img_response = download_with_retry(img_url)
                                
                                with open(src, 'wb') as f:
                                    f.write(img_response.content)
                                
                            except Exception as e:
                                print(f"  Failed to download {img_url}: {e}")
                                continue
                    else:
                        # Original URL, need to download and update HTML
                        img_url = urljoin(url, src)
                        
                        # Check if already downloaded
                        if img_url in downloaded_images:
                            img['src'] = downloaded_images[img_url]
                            html_modified = True
                            continue
                        
                        # Get filename and download
                        parsed_url = urlparse(img_url)
                        img_name = os.path.basename(parsed_url.path)
                        if not img_name or '.' not in img_name:
                            img_name = f"image_{image_counter}.jpg"
                        
                        local_path = os.path.join("images", img_name)
                        
                        # Handle filename conflicts
                        counter = 1
                        original_name = img_name
                        while os.path.exists(local_path):
                            if os.path.getsize(local_path) > 0:
                                img['src'] = local_path
                                downloaded_images[img_url] = local_path
                                html_modified = True
                                print(f"  Image already exists: {img_name}")
                                break
                            else:
                                name, ext = os.path.splitext(original_name)
                                img_name = f"{name}_{counter}{ext}"
                                local_path = os.path.join("images", img_name)
                                counter += 1
                        else:
                            try:
                                print(f"  Downloading image {j+1}/{len(img_tags)}: {img_name}")
                                time.sleep(1)
                                img_response = download_with_retry(img_url)
                                
                                with open(local_path, 'wb') as f:
                                    f.write(img_response.content)
                                
                                img['src'] = local_path
                                downloaded_images[img_url] = local_path
                                html_modified = True
                                image_counter += 1
                                
                            except Exception as e:
                                print(f"  Failed to download {img_url}: {e}")
                                continue
                
                # Save HTML if modified
                if html_modified:
                    with open(filename, 'w', encoding='utf-8') as f:
                        f.write(str(soup))
                    print(f"Updated {filename} with local image paths")
                
            except Exception as e:
                print(f"Error processing existing HTML file {filename}: {e}")
            
            continue
            
        print(f"\nDownloading page {i}/{len(page_numbers)} (startpos={startpos})...")
        time.sleep(1)  # 1 second delay before each request
        
        try:
            response = download_with_retry(url)
        except Exception as e:
            print(f"Failed to download page {startpos}: {e}")
            continue
        
        soup = BeautifulSoup(response.content, 'html.parser')
        
        # Find all images
        img_tags = soup.find_all('img')
        print(f"Found {len(img_tags)} images on page {i}")
        
        for j, img in enumerate(img_tags):
            src = img.get('src')
            if not src:
                continue
                
            # Make absolute URL
            img_url = urljoin(url, src)
            
            # Check if already downloaded in this session
            if img_url in downloaded_images:
                img['src'] = downloaded_images[img_url]
                continue
            
            # Get filename
            parsed_url = urlparse(img_url)
            img_name = os.path.basename(parsed_url.path)
            if not img_name or '.' not in img_name:
                img_name = f"image_{image_counter}.jpg"
            
            local_path = os.path.join("images", img_name)
            
            # Handle filename conflicts and check if file already exists
            counter = 1
            original_name = img_name
            while os.path.exists(local_path):
                # If file exists and has content, skip download
                if os.path.getsize(local_path) > 0:
                    img['src'] = local_path
                    downloaded_images[img_url] = local_path
                    print(f"  Image already exists: {img_name}")
                    break
                else:
                    # File exists but is empty, generate new name
                    name, ext = os.path.splitext(original_name)
                    img_name = f"{name}_{counter}{ext}"
                    local_path = os.path.join("images", img_name)
                    counter += 1
            else:
                # File doesn't exist, download it
                try:
                    print(f"  Downloading image {j+1}/{len(img_tags)}: {img_name}")
                    time.sleep(1)  # 1 second delay before each request
                    img_response = download_with_retry(img_url)
                    
                    with open(local_path, 'wb') as f:
                        f.write(img_response.content)
                    
                    # Update HTML to use local path
                    img['src'] = local_path
                    downloaded_images[img_url] = local_path
                    image_counter += 1
                    
                except Exception as e:
                    print(f"  Failed to download {img_url}: {e}")
                    continue
        
        # Save modified HTML with startpos in filename
        filename = f"911_timeline_startpos_{startpos}.html"
        with open(filename, 'w', encoding='utf-8') as f:
            f.write(str(soup))
        
        print(f"Page {i} saved as {filename}")
    
    print(f"\nDownload completed!")
    print(f"Total images in directory: {len([f for f in os.listdir('images') if os.path.isfile(os.path.join('images', f))])}")
    print(f"Total HTML files: {len(glob.glob('911_timeline_startpos_*.html'))}")

if __name__ == "__main__":
    download_page_with_images("data")
