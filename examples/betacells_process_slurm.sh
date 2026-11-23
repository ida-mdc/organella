#!/bin/bash
# The beta-cell report on one node: every cell of DATA measured and meshed into OUT.parquet and OUT_meshes.
#
#   sbatch examples/betacells_process_slurm.sh DATA OUT.parquet
#
# DATA is the folder holding high/ and low/ with each cell's masks and labels. This is the `result` folder of the
# mitochondria run, which holds the mitochondria labels beside links to the other files.
# OUT must be a name that no earlier run used. Geometry from an earlier run with the same settings is kept when asked
# for, and a new name cannot pick it up.
# The measuring is betacells.sh, run in the project's environment.
#SBATCH --job-name=betacells
#SBATCH --partition=normal
#SBATCH --cpus-per-task=16
#SBATCH --mem=200G
#SBATCH --time=1-00:00:00
#SBATCH --output=betacells-%j.log
set -eu

data=${1:?usage: sbatch examples/betacells_process_slurm.sh DATA OUT.parquet}
out=${2:?usage: sbatch examples/betacells_process_slurm.sh DATA OUT.parquet}

cd "${SLURM_SUBMIT_DIR:-.}"
uv run sh examples/betacells.sh "$data" "$out" --threads "${SLURM_CPUS_PER_TASK:-16}"
