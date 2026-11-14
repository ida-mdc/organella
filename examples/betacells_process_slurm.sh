#!/bin/bash
# The beta-cell report on one node: every cell of DATA measured and meshed into OUT.parquet and OUT_meshes.
#
#   sbatch examples/betacells_process_slurm.sh DATA OUT.parquet
#
# DATA is the folder holding high/ and low/ with each cell's masks and labels (the `result` folder of the mitochondria run, which has
# the mitochondria labels beside links to the rest). OUT must be a name no earlier run used: geometry from an earlier run under the
# same settings is kept when asked for, and a new name cannot pick it up. The options are those of betacells.sh.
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
uv run organella process "$data" -p high -p low -o "$out" --threads "${SLURM_CPUS_PER_TASK:-16}" \
    --object-mask membrane --object-noun cell --with-mesh --distance-histograms \
    --voxel-size-um 0.016,0.016,0.016 --baseline-exclude nucleus --geometry-as microtubules=tube+skeleton
