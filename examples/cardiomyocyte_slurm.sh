#!/bin/bash
# The cardiomyocyte micrographs measured: run examples/cardiomyocyte_example.py first, then
#   sbatch examples/cardiomyocyte_slurm.sh ../data/cardiomyocyte_input ../data/cardiomyocyte
#SBATCH --job-name=cardiomyocyte
#SBATCH --partition=normal
#SBATCH --cpus-per-task=8
#SBATCH --mem=96G
#SBATCH --time=08:00:00
#SBATCH --output=cardiomyocyte-%j.log
set -eu
in=${1:?usage: sbatch examples/cardiomyocyte_slurm.sh INPUT OUT}
out=${2:?usage: sbatch examples/cardiomyocyte_slurm.sh INPUT OUT}
uv run organella process "$in" -p KO -p unmarked -o "$out.parquet" --mesh-dir "${out}_meshes" --threads "${SLURM_CPUS_PER_TASK:-4}" \
    --object-mask cell --object-noun cell --with-mesh --voxel-size-um 0.005938,0.005938 --reach-um 0.5 --chunk-edge 192
