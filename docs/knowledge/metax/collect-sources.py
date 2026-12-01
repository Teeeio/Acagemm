"""Read bounded official documentation; retain hashes/links, not manual copies."""
import argparse
import datetime
import hashlib
import json
from pathlib import Path
from urllib.parse import quote, urljoin, urlsplit, urldefrag
from urllib.request import Request, urlopen
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent
PREFIX = 'https://developer.metax-tech.com/api/client/document/preview/'

def url(category, title, version, product='曦云C500系列', page='index.html'):
    return PREFIX + '/'.join(quote(p, safe='') for p in (category, title, product, version)) + '/' + quote(page, safe='/')

def fetch(address):
    if urlsplit(address).hostname not in ('developer.metax-tech.com', 'raw.githubusercontent.com'):
        raise ValueError('Unapproved source host')
    with urlopen(Request(address, headers={'User-Agent': 'OperatorStudio-DocumentationReader/1.0'}), timeout=25) as response:
        data = response.read(4_000_001)
        if len(data) > 4_000_000:
            raise ValueError('Source too large')
        final_url = response.url
    return data, final_url

def inspect(address, source_id, version, preview=False):
    data, final_url = fetch(address)
    soup = BeautifulSoup(data, 'html.parser')
    main = soup.select_one('[role=main]') or soup.select_one('main') or soup
    entry = {'id': source_id, 'url': address, 'resolvedUrl': final_url,
             'retrievedAt': datetime.datetime.now(datetime.timezone.utc).isoformat(),
             'sha256': hashlib.sha256(data).hexdigest(), 'bytes': len(data),
             'title': soup.title.get_text(strip=True) if soup.title else source_id,
             'version': version, 'reviewStatus': 'reviewed-document-only',
             'capture': 'HTTPS public page bytes hashed; original copyrighted manual not redistributed'}
    links = list(dict.fromkeys(urljoin(address, a.get('href')) for a in main.select('a[href]')))
    toc = [{'text': a.get_text(' ', strip=True), 'url': urljoin(address, a.get('href'))}
           for a in main.select('a[href]') if a.get_text(' ', strip=True) not in ('', '')]
    print(json.dumps({'id': source_id, 'title': entry['title'], 'links': toc[:45],
                      **({'text': main.get_text(' ', strip=True)[:16000]} if preview else {})}, ensure_ascii=False))
    return entry

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--catalog', action='store_true')
    ap.add_argument('--url')
    ap.add_argument('--id')
    ap.add_argument('--version')
    ap.add_argument('--preview', action='store_true')
    args = ap.parse_args()
    if args.catalog:
        records = []
        for line in (ROOT / 'sources/catalog-observed.txt').read_text(encoding='utf-8').splitlines():
            if not line or line.startswith('#'):
                continue
            category, title, version, product = line.split('|')
            records.append({'category': category, 'title': title, 'version': version,
                            'productPath': product, 'url': url(category, title, version, product),
                            'reviewStatus': 'catalog-only'})
        assert len(records) == 66 and len({r['url'] for r in records}) == 66
        (ROOT / 'sources/catalog.json').write_text(json.dumps({'schema': 'metax-document-catalog/v1',
            'source': 'https://developer.metax-tech.com/doc', 'observedOn': '2026-10-12',
            'method': '66 rendered document links, page size 100; path components transcribed from observed hrefs',
            'contentReview': 'Only manifest sources were read; catalog inclusion is not content review',
            'documents': records}, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
        print('Indexed 66 observed document links')
    if args.url:
        assert args.id and args.version and '/' not in args.id and '\\' not in args.id
        entry = inspect(args.url, args.id, args.version, args.preview)
        directory = ROOT / 'source-reviews'
        directory.mkdir(exist_ok=True)
        (directory / (args.id + '.json')).write_text(json.dumps(entry, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')

if __name__ == '__main__':
    main()
