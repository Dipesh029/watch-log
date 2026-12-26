#!/usr/bin/env python3
"""Look up MangaUpdates series for the chapter-check workflow.

The script never prints titles, tokens, or reading progress.
"""

import json
import os
import re
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LIMITS = json.loads((ROOT / 'src' / 'limits.json').read_text(encoding='utf-8'))
API = 'https://api.mangaupdates.com/v1/series/'
ID_RE = re.compile(r'^[a-z0-9]{1,%d}$' % LIMITS['maxIdLength'])
RUN_RE = re.compile(r'^[A-Za-z0-9_-]{1,64}$')
CHUNK = 60000


class ApiError(Exception):
    def __init__(self, code):
        super().__init__(code)
        self.code = code


class HTTPSRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not str(newurl).startswith('https://'):
            raise ApiError('bad_url')
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def validate_request(data_raw, run):
    if not isinstance(run, str) or not RUN_RE.fullmatch(run):
        raise ValueError('invalid_run')
    if not isinstance(data_raw, str):
        raise ValueError('invalid_data')
    if len(data_raw.encode('utf-8')) > LIMITS['maxPayloadChars']:
        raise ValueError('payload_too_large')
    try:
        data = json.loads(data_raw)
    except json.JSONDecodeError as exc:
        raise ValueError('invalid_json') from exc
    if not isinstance(data, list):
        raise ValueError('data_not_list')
    if len(data) > LIMITS['maxItems']:
        raise ValueError('too_many_items')
    items = []
    seen = set()
    for entry in data:
        if not isinstance(entry, dict):
            continue
        item_id = entry.get('id')
        title = entry.get('t')
        if not isinstance(item_id, str) or not ID_RE.fullmatch(item_id) or item_id in seen:
            continue
        if not isinstance(title, str) or not title.strip() or len(title) > LIMITS['maxTitleLength']:
            continue
        seen.add(item_id)
        item = {'id': item_id, 't': title.strip()}
        if 'mid' in entry and entry['mid'] is not None:
            mid = entry['mid']
            if type(mid) is int and 0 < mid <= 10_000_000_000:
                item['mid'] = mid
            else:
                item['invalid_mid'] = True
        items.append(item)
    return items


def valid_latest(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value != value or value < 0 or value > 100000:
        return None
    return value


def request_with_retry(transport, path, body, sleep, attempts=4):
    delay = 1
    status = 0
    payload = None
    for attempt in range(attempts):
        status, payload, retry_after = transport(path, body)
        if status in (200, 404):
            return status, payload
        if status in (429, 500, 502, 503, 504) and attempt < attempts - 1:
            wait = retry_after if isinstance(retry_after, (int, float)) and 0 < retry_after <= 60 else delay
            sleep(wait)
            delay = min(delay * 2, 20)
            continue
        return status, payload
    return status, payload


def lookup_item(item, transport, sleep):
    if item.get('invalid_mid'):
        return {'status': 'failed', 'error': 'invalid_id'}
    try:
        if 'mid' in item:
            status, body = request_with_retry(transport, str(item['mid']), None, sleep)
            if status == 404:
                return {'status': 'unavailable'}
            if status != 200 or not isinstance(body, dict):
                code = 'rate_limited' if status == 429 else 'provider_%s' % status
                return {'status': 'failed', 'error': code}
            out = {'status': 'ok', 'mid': item['mid']}
            title = body.get('title')
            if isinstance(title, str) and title.strip():
                out['name'] = title.strip()[:LIMITS['maxTitleLength']]
            latest = valid_latest(body.get('latest_chapter'))
            if latest is not None:
                out['latest'] = latest
            return out
        status, body = request_with_retry(transport, 'search', {'search': item['t'], 'perpage': 5}, sleep)
        if status != 200 or not isinstance(body, dict):
            code = 'rate_limited' if status == 429 else 'provider_%s' % status
            return {'status': 'failed', 'error': code}
        results = body.get('results') if isinstance(body.get('results'), list) else []
        candidates = []
        for row in results:
            record = row.get('record') if isinstance(row, dict) else None
            if not isinstance(record, dict):
                continue
            mid = record.get('series_id')
            name = record.get('title')
            if type(mid) is not int or mid <= 0 or not isinstance(name, str) or not name.strip():
                continue
            candidate = {'mid': mid, 'name': name.strip()[:LIMITS['maxTitleLength']]}
            if type(record.get('year')) is int:
                candidate['year'] = record['year']
            candidates.append(candidate)
            if len(candidates) == 5:
                break
        return {'status': 'unmatched', 'candidates': candidates}
    except ApiError as exc:
        return {'status': 'failed', 'error': exc.code if re.fullmatch(r'[a-z0-9_]{1,40}', exc.code) else 'provider_error'}
    except Exception:
        return {'status': 'failed', 'error': 'provider_error'}


def build_result(run, items, transport, sleep=time.sleep, clock=None, pace=1):
    out = {}
    for index, item in enumerate(items):
        row = lookup_item(item, transport, sleep)
        if row.get('status') == 'ok':
            row['syncedAt'] = clock() if clock else time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())
        out[item['id']] = row
        if pace and index < len(items) - 1:
            sleep(pace)
    return {'schema': 1, 'run': run, 'items': out}


def urllib_transport(path, body, timeout=20, opener=None):
    url = API + str(path)
    if not url.startswith('https://api.mangaupdates.com/'):
        raise ApiError('bad_url')
    data = None if body is None else json.dumps(body).encode('utf-8')
    request = urllib.request.Request(
        url,
        data=data,
        headers={
            'Content-Type': 'application/json',
            'Accept': 'application/json',
            'User-Agent': 'watch-log/1.0'
        },
        method='POST' if body is not None else 'GET'
    )
    if opener is None:
        opener = urllib.request.build_opener(HTTPSRedirectHandler)
    try:
        with opener.open(request, timeout=timeout) as response:
            raw = response.read(1_000_000)
            return response.status, json.loads(raw.decode('utf-8')), None
    except urllib.error.HTTPError as exc:
        retry = None
        if exc.headers and exc.headers.get('Retry-After'):
            try:
                retry = float(exc.headers.get('Retry-After'))
            except ValueError:
                retry = None
        payload = None
        try:
            payload = json.loads(exc.read().decode('utf-8'))
        except Exception:
            payload = None
        return exc.code, payload, retry
    except (urllib.error.URLError, TimeoutError, json.JSONDecodeError, ApiError):
        return 503, None, None


def chunk_text(text, size=CHUNK):
    if text == '':
        return ['']
    return [text[index:index + size] for index in range(0, len(text), size)]


def publish_checks(repo, sha, token, run, text, post, sleep=time.sleep):
    if not isinstance(repo, str) or repo.count('/') != 1 or '..' in repo or not token or not sha or not run:
        raise ValueError('invalid_publish_target')
    parts = chunk_text(text)
    for index, part in enumerate(parts):
        name = 'watchlog-%s' % run if len(parts) == 1 else 'watchlog-%s-%02d' % (run, index)
        body = {
            'name': name,
            'head_sha': sha,
            'status': 'completed',
            'conclusion': 'success',
            'output': {
                'title': 'Chapter check',
                'summary': 'Part %d of %d. Reading progress is not included.' % (index + 1, len(parts)),
                'text': part
            }
        }
        delay = 1
        for attempt in range(4):
            status = post(repo, token, body)
            if status in (200, 201):
                break
            if status in (409, 429, 500, 502, 503) and attempt < 3:
                sleep(delay)
                delay = min(delay * 2, 20)
                continue
            raise ApiError('publish_%s' % status)
    return len(parts)


def github_post(repo, token, body, timeout=20):
    url = 'https://api.github.com/repos/%s/check-runs' % repo
    if not url.startswith('https://api.github.com/'):
        raise ApiError('bad_url')
    request = urllib.request.Request(
        url,
        data=json.dumps(body).encode('utf-8'),
        headers={
            'Accept': 'application/vnd.github+json',
            'Authorization': 'Bearer ' + token,
            'Content-Type': 'application/json',
            'User-Agent': 'watch-log/1.0',
            'X-GitHub-Api-Version': '2022-11-28'
        },
        method='POST'
    )
    opener = urllib.request.build_opener(HTTPSRedirectHandler)
    try:
        with opener.open(request, timeout=timeout) as response:
            response.read()
            return response.status
    except urllib.error.HTTPError as exc:
        return exc.code
    except (urllib.error.URLError, TimeoutError, ApiError):
        return 503


def write_result(path, result):
    text = json.dumps(result, separators=(',', ':'))
    temporary = path + '.tmp'
    with open(temporary, 'w', encoding='utf-8') as handle:
        handle.write(text)
    os.replace(temporary, path)
    return text


def main(argv, env=os.environ):
    run = env.get('RUN', '')
    if '--publish' in argv:
        path = env.get('RESULT_PATH', 'chapter-result.json')
        try:
            text = Path(path).read_text(encoding='utf-8')
            json.loads(text)
        except (OSError, json.JSONDecodeError):
            print('result missing', file=sys.stderr)
            return 1
        try:
            publish_checks(env.get('GITHUB_REPOSITORY', ''), env.get('GITHUB_SHA', ''), env.get('GITHUB_TOKEN', ''), run, text, github_post)
        except (ValueError, ApiError) as exc:
            print('publish failed: %s' % exc, file=sys.stderr)
            return 1
        return 0
    try:
        items = validate_request(env.get('DATA', ''), run)
    except ValueError as exc:
        print('invalid input: %s' % exc.args[0], file=sys.stderr)
        return 1
    result = build_result(run, items, urllib_transport)
    write_result(env.get('RESULT_PATH', 'chapter-result.json'), result)
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
