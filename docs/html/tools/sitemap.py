"""Check the deployed URL set and export it in Google's plain-text format."""
import sys
from html.parser import HTMLParser
from pathlib import Path
from xml.etree import ElementTree

BASE = "https://bojrodev.github.io/Resolver-Stable-Diffusion-Client-for-android/"


class Canonicals(HTMLParser):
    def __init__(self):
        super().__init__()
        self.urls = []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.urls.append(attrs.get("href"))


def build(site):
    urls = [node.text for node in ElementTree.parse(site / "sitemap.xml").findall("{*}url/{*}loc")]
    public = set()
    for page in site.glob("*.html"):
        html = page.read_text(encoding="utf-8")
        if html.strip() == f"google-site-verification: {page.name}":
            continue
        url = BASE if page.name == "index.html" else BASE + page.name
        parser = Canonicals()
        parser.feed(html)
        if parser.urls != [url]:
            raise SystemExit(f"{page.name} must have one canonical link to {url}")
        public.add(url)
    if not public or len(urls) != len(public) or set(urls) != public:
        raise SystemExit(f"Check sitemap.xml for duplicates or mismatched URLs: {public ^ set(urls)}")
    (site / "sitemap.txt").write_bytes("".join(url + "\n" for url in urls).encode("utf-8"))
    print(f"Verified {len(urls)} canonical URLs in both sitemaps")


if __name__ == "__main__":
    build(Path(sys.argv[1]))
