import os
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "bench/data"
OUT = Path(os.environ.get("CBV_BENCH_OUT", ROOT / "bench/out")).resolve()
