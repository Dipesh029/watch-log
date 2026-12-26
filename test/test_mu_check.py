import json
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
import mu_check


def noop(_seconds):
    return None


class ValidateTests(unittest.TestCase):
    def test_accepts_a_compact_list(self):
        items = mu_check.validate_request('[{"id":"abc123","t":"Title","mid":4}]', 'run_1')
        self.assertEqual(items, [{'id': 'abc123', 't': 'Title', 'mid': 4}])

    def test_rejects_malformed_json_without_echoing_it(self):
        with self.assertRaises(ValueError) as caught:
            mu_check.validate_request('{"token":"secret-token-value"}', 'run_1')
        self.assertEqual(caught.exception.args[0], 'data_not_list')
        self.assertNotIn('secret-token-value', caught.exception.args[0])

    def test_rejects_invalid_json_and_oversized_input(self):
        with self.assertRaises(ValueError):
            mu_check.validate_request('{', 'run_1')
        with self.assertRaises(ValueError):
            mu_check.validate_request('[]', 'bad run')
        huge = json.dumps([{'id': 'abc123', 't': 'x'}] * 301)
        with self.assertRaises(ValueError) as caught:
            mu_check.validate_request(huge, 'run_1')
        self.assertEqual(caught.exception.args[0], 'too_many_items')

    def test_duplicate_ids_are_not_processed_twice(self):
        items = mu_check.validate_request(
            '[{"id":"abc123","t":"One"},{"id":"abc123","t":"Two"}]', 'run_1')
        self.assertEqual(len(items), 1)
        self.assertEqual(items[0]['t'], 'One')


class LookupTests(unittest.TestCase):
    def test_invalid_id_does_not_search(self):
        calls = []

        def transport(path, body):
            calls.append((path, body))
            return 200, {}, None

        result = mu_check.lookup_item(
            {'id': 'abc123', 't': 'MySecretListTitle', 'invalid_mid': True}, transport, noop)
        self.assertEqual(result, {'status': 'failed', 'error': 'invalid_id'})
        self.assertEqual(calls, [])
        self.assertNotIn('MySecretListTitle', json.dumps(result))

    def test_empty_search_is_unmatched_and_a_single_hit_is_not_chosen(self):
        def transport(path, body):
            self.assertEqual(path, 'search')
            if body['search'] == 'none':
                return 200, {'results': []}, None
            return 200, {'results': [{'record': {'series_id': 9, 'title': 'Only', 'year': 2011}}]}, None

        empty = mu_check.lookup_item({'id': 'abc123', 't': 'none'}, transport, noop)
        self.assertEqual(empty, {'status': 'unmatched', 'candidates': []})
        one = mu_check.lookup_item({'id': 'abc123', 't': 'MySecretListTitle'}, transport, noop)
        self.assertEqual(one['status'], 'unmatched')
        self.assertEqual(one['candidates'][0]['mid'], 9)
        self.assertNotIn('MySecretListTitle', json.dumps(one))

    def test_missing_series_and_bad_chapter_do_not_invent_data(self):
        def missing(path, body):
            self.assertEqual(path, '15')
            self.assertIsNone(body)
            return 404, None, None

        self.assertEqual(
            mu_check.lookup_item({'id': 'abc123', 't': 'Title', 'mid': 15}, missing, noop),
            {'status': 'unavailable'})

        def malformed(path, body):
            return 200, {'title': 'Official', 'latest_chapter': 'soon'}, None

        result = mu_check.lookup_item({'id': 'abc123', 't': 'Title', 'mid': 15}, malformed, noop)
        self.assertEqual(result['status'], 'ok')
        self.assertEqual(result['name'], 'Official')
        self.assertNotIn('latest', result)

    def test_rate_limit_is_retried(self):
        calls = {'n': 0}
        waits = []

        def transport(path, body):
            calls['n'] += 1
            if calls['n'] == 1:
                return 429, None, None
            return 200, {'title': 'Official', 'latest_chapter': 3}, None

        result = mu_check.lookup_item(
            {'id': 'abc123', 't': 'Title', 'mid': 4}, transport, waits.append)
        self.assertEqual(result['latest'], 3)
        self.assertGreaterEqual(len(waits), 1)
        self.assertEqual(calls['n'], 2)

    def test_bool_mid_is_invalid(self):
        items = mu_check.validate_request('[{"id":"abc123","t":"Title","mid":true}]', 'run_1')
        self.assertTrue(items[0]['invalid_mid'])


class PublishTests(unittest.TestCase):
    def test_publish_chunks_and_does_not_log_the_token(self):
        posted = []

        def post(repo, token, body):
            posted.append((repo, token, body))
            return 201

        parts = mu_check.publish_checks(
            'Dipesh029/watch-log', 'a' * 40, 'secret-token-value', 'run_1', 'X' * 60010, post, noop)
        self.assertEqual(parts, 2)
        self.assertEqual(posted[0][2]['name'], 'watchlog-run_1-00')
        self.assertEqual(posted[1][2]['name'], 'watchlog-run_1-01')
        self.assertNotIn('secret-token-value', json.dumps(posted[0][2]))
        self.assertEqual(posted[0][1], 'secret-token-value')

    def test_failed_publish_error_has_no_token(self):
        def post(repo, token, body):
            return 500

        with self.assertRaises(mu_check.ApiError) as caught:
            mu_check.publish_checks('Dipesh029/watch-log', 'abc', 'secret-token-value', 'run_1', '{}', post, noop)
        self.assertNotIn('secret-token-value', str(caught.exception))

    def test_main_rejects_bad_input_without_writing_a_result(self, ):
        path = Path(__file__).resolve().parent / 'no-result.json'
        if path.exists():
            path.unlink()
        code = mu_check.main([''], {
            'RUN': 'run_1',
            'DATA': '{"title":"MySecretListTitle"}',
            'RESULT_PATH': str(path)
        })
        self.assertEqual(code, 1)
        self.assertFalse(path.exists())


if __name__ == '__main__':
    unittest.main()
