# tiny-spreadsheet-01-run-20261201

[![make.fun · tiny-spreadsheet-01-run-20261201](https://make.fun/badge/tiny-spreadsheet-01-run-20261201.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![rank](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/jthrslm/tiny-spreadsheet-01-run-20261201/rank.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)
[![reward](https://make.fun/badge/tiny-spreadsheet-01-run-20261201/jthrslm/tiny-spreadsheet-01-run-20261201/reward.svg)](https://make.fun/bounty/tiny-spreadsheet-01-run-20261201?utm_source=github&utm_medium=readme&utm_campaign=tiny-spreadsheet-01-run-20261201)

A from-scratch evaluator for make.fun's tiny spreadsheet formula subset v1: references and ranges, arithmetic with the subset's precedence (`^` left-associative, sign tighter than `^`, postfix `%`), comparisons with the number < text < boolean order, SUM/AVERAGE/MIN/MAX/COUNT, IF (lazy branches), VLOOKUP/INDEX/MATCH with the three lookup types, CONCAT/LEFT/RIGHT/LEN, DATE/YEAR/MONTH/DAY over Excel serials, the subset's coercions and error codes, and `#CIRC!` for cells on a circular reference (Tarjan over the static reference graph).

`main.ts` (Node 22, standard library only) reads every workbook under `/input/<id>/` and writes `/output/<id>/values.txt`. Local run:

```sh
mkdir -p out && MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Verified against the kit's practice set and a hand-built edge-case workbook (circular references, error propagation, coercions, lookups, dates).
