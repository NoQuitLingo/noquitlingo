# Local Corpus A/B Benchmarks

`run_ab.py` is the supported interface for reusable EPUB and MDict corpus A/B
benchmarks. The implementation keeps orchestration concerns such as input
hashing, revision identity, timeouts, alternating execution order, statistics,
run indexing, and result reuse separate from the EPUB and MDict comparison
logic.

Real inputs, machine-specific configuration, logs, and reports belong under
the ignored `.local/benchmarks/` directory. Do not add them to this directory.

Start with the
[content import benchmarking playbook](../../docs/playbooks/content-import-benchmarking.md).
