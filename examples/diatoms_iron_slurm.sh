#!/bin/bash
# The iron-limited diatoms on one node: the masks are fetched, then every cell is measured and meshed.
#
#   sbatch examples/diatoms_iron_slurm.sh DATA OUT.parquet     # DATA is where diatoms_iron_input goes; geometry in OUT_meshes
#SBATCH --job-name=diatoms-iron
#SBATCH --partition=normal
#SBATCH --cpus-per-task=16
#SBATCH --mem=120G
#SBATCH --time=12:00:00
#SBATCH --output=diatoms-iron-%j.log
set -eu
data=${1:?usage: sbatch examples/diatoms_iron_slurm.sh DATA OUT.parquet}
out=${2:?usage: sbatch examples/diatoms_iron_slurm.sh DATA OUT.parquet}
cd "${SLURM_SUBMIT_DIR:-.}"
uv run examples/diatoms_iron_example.py "$data"
groups=()
for g in "$data"/diatoms_iron_input/*/; do groups+=(-p "$(basename "$g")"); done
uv run organella process "$data/diatoms_iron_input" "${groups[@]}" -o "$out" --threads "${SLURM_CPUS_PER_TASK:-16}" \
    --object-mask cell --object-noun cell --with-mesh --voxel-size-um 0.016,0.016,0.016
