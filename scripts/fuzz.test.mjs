// Tests of scripts/fuzz.mjs: how the list of the targets of `cargo bolero test` is read, split into
// the jobs of .github/workflows/fuzz.yml, and run.
//
// Run with `node --test "scripts/*.test.mjs"`. The `guard` job of scripts/checks.mjs runs it.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { commandFor, share, targetsFrom } from './fuzz.mjs';

// As `cargo bolero list` prints the targets: a line of JSON each, with empty lines between
const LISTED = `{"package":"flatmarkdown-ast2html","test":"rendering_any_ast_does_not_panic"}

{"package":"flatmarkdown","test":"hashtags::tests::hashtag_scanner_splits_longer_texts_of_its_characters_into_parts_that_join_back"}

{"package":"flatmarkdown","test":"any_text_parses_as_a_body"}
`;

const targets = n => Array.from({ length: n }, (_, i) => ({ package: 'p', test: `t${String(i).padStart(2, '0')}` }));

// `cargo bolero list`の出力の、JSONの行を対象として読み、パッケージと名前の順に並べる。`::`のある名前（src/の下のテスト）は、1つの名前のまま読む。
test('reads each line of JSON that cargo bolero list prints as a target, in the order of the package and the name', () => {
    assert.deepEqual(targetsFrom(`   Compiling flatmarkdown v0.11.1\n${LISTED}`), [
        { package: 'flatmarkdown', test: 'any_text_parses_as_a_body' },
        { package: 'flatmarkdown', test: 'hashtags::tests::hashtag_scanner_splits_longer_texts_of_its_characters_into_parts_that_join_back' },
        { package: 'flatmarkdown-ast2html', test: 'rendering_any_ast_does_not_panic' },
    ]);
});

// 一覧は、分に分けても、どの対象もちょうど1つの分に入り、分の大きさの差は1つまでである。
test('each target goes to exactly one share, and the shares differ by one target at most', () => {
    const all = targets(30);
    const shares = [1, 2, 3].map(k => share(all, k, 3));
    assert.deepEqual(
        shares.map(s => s.length),
        [10, 10, 10],
    );
    assert.deepEqual(shares.flat().sort((a, b) => a.test.localeCompare(b.test)), all);
    assert.deepEqual(
        [1, 2, 3].map(k => share(targets(31), k, 3).length),
        [11, 10, 10],
    );
});

// 一覧が空なら、分けずに失敗する。bolero listが何も読めなかったのに、ジョブが通ってはならない。
test('an empty list fails', () => {
    assert.deepEqual(targetsFrom('   Compiling flatmarkdown v0.11.1\n'), []);
    assert.throws(() => share([], 1, 3), /no target/);
});

// 対象が1つも選ばれない分は、失敗する。
test('a share that gets no target fails', () => {
    assert.equal(share(targets(2), 2, 3).length, 1);
    assert.throws(() => share(targets(2), 3, 3), /no target/);
});

// 分の指定が、1からnまでの数でなければ、失敗する。
test('a share that is not a number from 1 to n fails', () => {
    for (const [k, n] of [
        [0, 3],
        [4, 3],
        [1.5, 3],
        [NaN, 3],
        [1, 0],
    ]) {
        assert.throws(() => share(targets(30), k, n), /share/, `${k}/${n}`);
    }
});

// 対象を回すコマンドは、パッケージと、テストのフルネーム（`::`を含めて）を、それぞれ1つの引数で渡す。
test('the command of a target passes its package and its full name as one argument each', () => {
    assert.deepEqual(commandFor({ package: 'flatmarkdown', test: 'page::metadata_scanner_tests::metadata_scanner_takes_longer_lines_of_its_characters' }, { toolchain: 'nightly', time: '1min' }), [
        'cargo',
        ['+nightly', 'bolero', 'test', '-p', 'flatmarkdown', 'page::metadata_scanner_tests::metadata_scanner_takes_longer_lines_of_its_characters', '-T', '1min'],
    ]);
});
