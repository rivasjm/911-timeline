
# Input and output file paths
input_file = "timeline_data.json"
output_file = "titles_only.txt"

def main():
    import json
    with open(input_file, "r") as f:
        events = json.load(f)
    with open(output_file, "w") as f:
        for event in events:
            title = event.get("title", "")
            f.write(title + "\n")
    print(f"Output written to {output_file}")

if __name__ == "__main__":
    main()
