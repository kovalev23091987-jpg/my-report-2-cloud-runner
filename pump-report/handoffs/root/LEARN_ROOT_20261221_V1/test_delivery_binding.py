"""Synthetic-only checks for linking a learning fact to its delivered card."""
import copy
import unittest

from ledger import blank, capture, digest, verify_delivery_link
from test_pipeline import T, market


def delivery_fact():
    instrument = 'BINGX:USDT_M:SIM1:SAMPLE1-USDT'
    source_sha = 'b' * 64
    link = dict(
        state='SENT', mode='AUTO', run_purpose='PRODUCTION', run_id='run-sim-1',
        analysis_key='pump:analysis:sim-1', instrument_id=instrument,
        analysis_ts=T, card_id='card-sim-1', message_id='message-sim-1',
        text_hash='a' * 64, recipient='recipient-sim', send_started_ts=T + 100,
        ack_received_ts=T + 200, saved_delivery_json_sha256='c' * 64,
        source_value_json_sha256=source_sha,
    )
    fact = dict(run_id='run-sim-1', original_key='pump:analysis:sim-1', mode='AUTO',
                cut=T, source_value_json_sha256=source_sha,
                market={'instrument': instrument}, delivery_link=link)
    return fact, link


class DeliveryBinding(unittest.TestCase):
    def test_exact_delivery_link_and_rejections(self):
        fact, link = delivery_fact()
        self.assertEqual(verify_delivery_link(fact, T + 300), link)

        cases = [
            ({'run_id': 'other-run'}, 'DELIVERY_BINDING'),
            ({'analysis_key': 'pump:analysis:other'}, 'DELIVERY_BINDING'),
            ({'instrument_id': 'BINGX:USDT_M:SIM2:SAMPLE2-USDT'}, 'DELIVERY_BINDING'),
            ({'source_value_json_sha256': 'd' * 64}, 'DELIVERY_BINDING'),
            ({'state': 'READY'}, 'DELIVERY_PURPOSE'),
            ({'run_purpose': 'DEVELOPMENT'}, 'DELIVERY_PURPOSE'),
            ({'ack_received_ts': T + 301}, 'DELIVERY_CLOCK'),
            ({'text_hash': 'not-a-sha'}, 'DELIVERY_DIGEST'),
        ]
        for changes, reason in cases:
            with self.subTest(changes=changes):
                altered = copy.deepcopy(fact)
                altered['delivery_link'].update(changes)
                with self.assertRaisesRegex(ValueError, reason):
                    verify_delivery_link(altered, T + 300)

    def test_observed_capture_requires_delivery_link_before_mutation(self):
        fact = copy.deepcopy(market(1)['fact'])
        fact['origin'] = 'OBSERVED'
        state = blank('OBSERVED')
        before = copy.deepcopy(state)

        with self.assertRaisesRegex(ValueError, 'DELIVERY_MISSING'):
            capture(state, {'fact': fact, 'sha256': digest(fact)}, T)

        self.assertEqual(state, before)


if __name__ == '__main__':
    unittest.main()
