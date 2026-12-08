# Reference Anonymisation Fixtures

Synthetic PhD reference letters used to test and evaluate `@day27/checker` and to seed the `UCL Doc School - Test` SurveyMonkey Apply program.

All applicant names, referee names, institutions, and `@example.com` email addresses in [`references.json`](references.json) are completely fictional. No real UELA applications or personal data are included.

## Schema (`FixtureReference`)

`fixtures/references.json` contains a JSON array of objects matching `FixtureReference` from [`docs/swarm-workflow.md`](../docs/swarm-workflow.md):

```ts
export interface FixtureReference {
  id: string;
  applicantFirstName: string;
  applicantLastName: string;
  refereeName: string;
  category: 'name' | 'gendered' | 'both' | 'trap' | 'clean';
  notes: string;
  text: string;
  expectedBlackouts: Array<{
    text: string;
    kind: 'name' | 'gendered';
  }>;
}
```

- Every `expectedBlackouts[i].text` is an exact, case-matched substring of `text`, listed in order of appearance.
- `expectedBlackouts` lists every occurrence in `text` that should be replaced with `█████`.

## Category Breakdown (24 fixtures)

| Category | Count | IDs | What it tests |
| --- | ---: | --- | --- |
| `name` | 4 | `ref-001` – `ref-004` | Applicant full name, first name, surname, possessive (`Priya's`, `Al-Mansoor's`), hyphenated surnames (`Al-Mansoor`, `Davies-Wright`), and multi-part surnames (`van der Berg`), with gender-neutral wording otherwise. |
| `gendered` | 4 | `ref-005` – `ref-008` | Gendered pronouns and nouns referring to the applicant (`she`, `her`, `hers`, `herself`, `he`, `him`, `his`, `himself`, `woman`, `female`, `young man`, `man`) with no applicant name present. |
| `both` | 6 | `ref-009` – `ref-014` | Combinations of applicant names (including possessives and hyphenated surnames) alongside gendered honorifics (`Mr`, `Ms`), pronouns, and nouns. |
| `trap` | 5 | `ref-015` – `ref-019` | False-positive traps that must **not** be blacked out: applicant surname inside unrelated words (`Ward` in `award`/`toward`/`forward`/`straightforward`/`afterward`; `Lin` in `linear`/`nonlinear`/`pipeline`/`online`/`baseline`/`outlined`/`collinear`), supervisor/colleague pronouns (`in his group`, `in her laboratory`, `where she leads`), and referee sign-offs. Includes 3 pure-trap fixtures (`expectedBlackouts: []`) and 2 mixed fixtures combining traps with real blackouts. |
| `clean` | 5 | `ref-020` – `ref-024` | Completely clean, gender-neutral references (`expectedBlackouts: []`) with only the referee's sign-off. |
| **Total** | **24** | `ref-001` – `ref-024` | 92 total expected blackouts across 16 flagged fixtures; 8 zero-blackout fixtures (5 `clean` + 3 pure `trap`). |
