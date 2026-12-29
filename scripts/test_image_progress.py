import sys
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from api.image_progress import animation_keywords, is_progress_asset, prompt_keywords
from api import agent


class ImageKeywords(unittest.TestCase):
    def test_keywords_must_match_both_the_confirmed_description_and_positive_prompt(self):
        values = [{'text_zh': '森林', 'prompt_en': 'forest'}, {'text_zh': '湖畔', 'prompt_en': 'lakeside'},
                  {'text_zh': '人物', 'prompt_en': 'people'}, {'text_zh': '森林', 'prompt_en': 'forest'}]
        self.assertEqual(prompt_keywords(values, 'forest tea room, lakeside', '森林茶室'), [{'text_zh': '森林', 'prompt_en': 'forest'}])
        self.assertEqual(prompt_keywords([values[0]], 'deforestation room', '森林'), [])

    def test_keyword_metadata_does_not_rewrite_the_model_prompt(self):
        original = 'tea room, forest, warm sunlight'
        parsed = {'prompt': original, 'negative_prompt': 'people', 'defaults_zh': [], 'keywords': [
            {'text_zh': '茶室', 'prompt_en': 'tea room'}, {'text_zh': '森林', 'prompt_en': 'forest'},
            {'text_zh': '湖泊', 'prompt_en': 'lake'}, {'text_zh': '人物', 'prompt_en': 'people'}]}
        with patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch('api.agent._complete', return_value=parsed):
            compiled = agent.compile_prompt('森林中的茶室，暖色晨光', '不要人物')
        self.assertEqual(compiled['prompt'], original)
        self.assertEqual([v['text_zh'] for v in compiled['keywords']], ['茶室', '森林'])

    def test_legacy_metadata_uses_only_existing_positive_prompt_fragments(self):
        result = animation_keywords({}, 'oak room, soft light', '原木房间，柔和光线')
        self.assertEqual([v['prompt_en'] for v in result], ['oak room', 'soft light'])

    def test_sparse_valid_keywords_are_filled_from_the_actual_prompt_without_a_provider_call(self):
        prompt = 'floating castle in the sky, fairytale fantasy style, pastel pink and light blue, rounded spires, soft mist, cloud base, warm lighting, digital art'
        compiled = {'keywords': [{'text_zh': '云', 'prompt_en': 'cloud base'}]}
        with patch('api.agent._review_candidate', return_value={'verdict': 'pass', 'issues': []}), patch('api.agent._complete', side_effect=AssertionError('No extra provider request')):
            values = animation_keywords(compiled, prompt, '云上的城堡')
        self.assertEqual(len(values), 8)
        self.assertEqual(values[0]['text_zh'], '云')
        self.assertTrue(all(value['prompt_en'] in prompt for value in values))
        self.assertEqual(len({value['prompt_en'].casefold() for value in values}), 8)

    def test_long_prompt_without_commas_still_supplies_literal_display_fragments(self):
        prompt = 'A serene wooden bedroom with morning sunlight and shoji doors overlooking a green garden'
        values = animation_keywords({}, prompt)
        self.assertGreaterEqual(len(values), 4)
        self.assertTrue(all(value['prompt_en'] in prompt for value in values))

    def test_asset_names_are_bounded_without_paths_or_internal_tensor_files(self):
        for name in ['diffusion.json', 'diffusion-noise.png', 'diffusion-step-030.jpg']:
            self.assertTrue(is_progress_asset(name))
        for name in ['../diffusion.json', 'diffusion-step-030.jpg/../../.env', 'latents.pt', 'diffusion-step-1000.jpg']:
            self.assertFalse(is_progress_asset(name))


if __name__ == '__main__':
    unittest.main(verbosity=2)
