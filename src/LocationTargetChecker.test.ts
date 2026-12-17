/*
 * Copyright 2026 The Stale Entity Cleanup Module Authors
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { mockServices } from '@backstage/backend-test-utils';
import { NotFoundError } from '@backstage/errors';
import { DefaultLocationTargetChecker } from './LocationTargetChecker';

describe('DefaultLocationTargetChecker', () => {
  it('maps read results to target states', async () => {
    const reader = mockServices.urlReader.mock();
    const checker = new DefaultLocationTargetChecker(reader);

    reader.search.mockResolvedValueOnce({
      files: [
        { url: 'https://x/a.yaml', content: async () => Buffer.from('') },
      ],
      etag: 'e',
    });
    await expect(checker.check('url', 'https://x/a.yaml')).resolves.toBe(
      'present',
    );

    reader.search.mockResolvedValueOnce({ files: [], etag: 'e' });
    await expect(checker.check('url', 'https://x/*.yaml')).resolves.toBe(
      'missing',
    );

    reader.search.mockRejectedValueOnce(new NotFoundError('gone'));
    await expect(checker.check('url', 'https://x/b.yaml')).resolves.toBe(
      'missing',
    );

    reader.search.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(checker.check('url', 'https://x/c.yaml')).resolves.toBe(
      'unknown',
    );

    await expect(checker.check('file', __filename)).resolves.toBe('present');
    await expect(
      checker.check('file', `${__dirname}/does-not-exist.yaml`),
    ).resolves.toBe('missing');
    await expect(checker.check('github-org', 'https://x')).resolves.toBe(
      'unknown',
    );
  });
});
