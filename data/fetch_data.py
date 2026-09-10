import requests
from bs4 import BeautifulSoup
import os
from urllib.parse import urljoin, urlparse
import time
import glob

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
HTML_DIR = os.path.join(BASE_DIR, "html")
IMAGES_DIR = os.path.join(BASE_DIR, "img")

def image_rel_path(img_name):
    return f"../img/{img_name}"

def local_image_path(src):
    """Resolve an image src found in HTML to its path on disk."""
    return os.path.join(IMAGES_DIR, os.path.basename(src))

def is_local_image(src):
    return src.startswith(("images/", "img/", "../images/", "../img/"))

def image_name_from_src(src):
    return os.path.basename(src)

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

def resolve_conflict(local_path, original_name):
    """Return a non-existing path, or the existing non-empty path."""
    counter = 1
    while os.path.exists(local_path):
        if os.path.getsize(local_path) > 0:
            return local_path, True
        name, ext = os.path.splitext(original_name)
        img_name = f"{name}_{counter}{ext}"
        local_path = os.path.join(IMAGES_DIR, img_name)
        counter += 1
    return local_path, False

def download_images_from_html(soup, page_url, downloaded_images, image_counter):
    """Download/inline images referenced by the HTML and rewrite their src. Returns image_counter."""
    img_tags = soup.find_all('img')
    print(f"Found {len(img_tags)} images")

    for j, img in enumerate(img_tags):
        src = img.get('src')
        if not src:
            continue

        if is_local_image(src):
            local_path = local_image_path(src)
            if os.path.exists(local_path) and os.path.getsize(local_path) > 0:
                continue
            # Need to re-download this image
            img_url = urljoin(page_url, image_name_from_src(src))
            try:
                print(f"  Re-downloading missing image {j+1}/{len(img_tags)}: {os.path.basename(src)}")
                time.sleep(1)
                img_response = download_with_retry(img_url)
                with open(local_path, 'wb') as f:
                    f.write(img_response.content)
            except Exception as e:
                print(f"  Failed to download {img_url}: {e}")
            continue

        # Original URL, need to download and update HTML
        img_url = urljoin(page_url, src)

        if img_url in downloaded_images:
            img['src'] = downloaded_images[img_url]
            continue

        parsed_url = urlparse(img_url)
        img_name = os.path.basename(parsed_url.path)
        if not img_name or '.' not in img_name:
            img_name = f"image_{image_counter}.jpg"

        local_path = os.path.join(IMAGES_DIR, img_name)
        local_path, existed = resolve_conflict(local_path, img_name)

        if existed:
            img['src'] = image_rel_path(os.path.basename(local_path))
            downloaded_images[img_url] = img['src']
            print(f"  Image already exists: {os.path.basename(local_path)}")
            continue

        try:
            print(f"  Downloading image {j+1}/{len(img_tags)}: {os.path.basename(local_path)}")
            time.sleep(1)
            img_response = download_with_retry(img_url)
            with open(local_path, 'wb') as f:
                f.write(img_response.content)
            img['src'] = image_rel_path(os.path.basename(local_path))
            downloaded_images[img_url] = img['src']
            image_counter += 1
        except Exception as e:
            print(f"  Failed to download {img_url}: {e}")
            continue

    return image_counter

def download_page_with_images(root_folder=BASE_DIR):
    os.makedirs(HTML_DIR, exist_ok=True)
    os.makedirs(IMAGES_DIR, exist_ok=True)

    base_url = "https://web.archive.org/web/20210918023722/http://www.historycommons.org/timeline.jsp?timeline=complete_911_timeline"

    # Check for existing HTML files to skip
    existing_html_files = set()
    for html_file in glob.glob(os.path.join(HTML_DIR, "911_timeline_startpos_*.html")):
        # Extract startpos from filename
        try:
            startpos = int(html_file.split("_")[-1].split(".")[0])
            existing_html_files.add(startpos)
        except ValueError:
            continue

    # Build dictionary of already downloaded images from filesystem
    downloaded_images = {}

    image_counter = len([f for f in os.listdir(IMAGES_DIR) if os.path.isfile(os.path.join(IMAGES_DIR, f))]) if os.path.exists(IMAGES_DIR) else 0

    # Generate page numbers from 0 to 7300 in increments of 100
    page_numbers = list(range(0, 7301, 100))

    for i, startpos in enumerate(page_numbers, 1):
        # Generate URL
        if startpos == 0:
            url = base_url
        else:
            url = f"{base_url}&startpos={startpos}"

        filename = f"911_timeline_startpos_{startpos}.html"
        file_path = os.path.join(HTML_DIR, filename)

        # Check if HTML file already exists
        if startpos in existing_html_files:
            print(f"HTML file for page {i}/{len(page_numbers)} (startpos={startpos}) already exists - checking images...")

            try:
                with open(file_path, 'r', encoding='utf-8') as f:
                    soup = BeautifulSoup(f.read(), 'html.parser')

                before = str(soup)
                image_counter = download_images_from_html(soup, url, downloaded_images, image_counter)

                if str(soup) != before:
                    with open(file_path, 'w', encoding='utf-8') as f:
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

        image_counter = download_images_from_html(soup, url, downloaded_images, image_counter)

        # Save modified HTML with startpos in filename
        with open(file_path, 'w', encoding='utf-8') as f:
            f.write(str(soup))

        print(f"Page {i} saved as {filename}")

    print(f"\nDownload completed!")
    print(f"Total images in directory: {len([f for f in os.listdir(IMAGES_DIR) if os.path.isfile(os.path.join(IMAGES_DIR, f))])}")
    print(f"Total HTML files: {len(glob.glob(os.path.join(HTML_DIR, '911_timeline_startpos_*.html')))}")

if __name__ == "__main__":
    download_page_with_images()
