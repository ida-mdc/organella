#!/bin/bash
# EMPIAR-12017 step 1 on the cluster: the cells of one animal at 32 nm and which are whole (see empiar12017_cells.py).
#   sbatch examples/empiar12017_cells_slurm.sh ../data/empiar12017/Lean_Fasted_9428_plasma_membrane_8-bit.zip ../data/empiar12017_lean_cells.zarr
#SBATCH --job-name=empiar-cells
#SBATCH --partition=normal
#SBATCH --cpus-per-task=2
#SBATCH --mem=64G
#SBATCH --time=04:00:00
#SBATCH --output=empiar-cells-%j.log
set -eu
uv run examples/empiar12017_cells.py "${1:?usage: sbatch examples/empiar12017_cells_slurm.sh ZIP OUT.zarr}" "${2:?}"
