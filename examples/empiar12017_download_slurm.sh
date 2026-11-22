#!/bin/bash
# EMPIAR-12017 (Parlakgül, Arruda et al., CC0): the lean-fasted and obese-fasted mouse liver, FIB-SEM at 8 nm, with the segmentations
# (cells, nucleus, mitochondria as instances, ER, lipid droplets) as zips of one TIFF per slice. About 48 GB; the file server
# answers a range request in seconds, so streaming a volume slice by slice is far slower than copying the zips once.
#
#   sbatch examples/empiar12017_download_slurm.sh ../data/empiar12017
#
# Resumable (wget -c): a job that hits the time limit and is submitted again carries on.
#SBATCH --job-name=empiar12017
#SBATCH --partition=normal
#SBATCH --cpus-per-task=2
#SBATCH --mem=4G
#SBATCH --time=12:00:00
#SBATCH --output=empiar12017-%j.log
set -eu
out=${1:?usage: sbatch examples/empiar12017_download_slurm.sh OUT}
base=https://ftp.ebi.ac.uk/empiar/world_availability/12017/data
mkdir -p "$out"
fetch() {   # folder, file
    wget -c -q --show-progress --tries=20 --waitretry=30 -O "$out/$2" "$base/$(echo "$1" | sed 's/ /%20/g')/$2" && echo "done $2"
}
for f in Lean_Fasted_9428_plasma_membrane_8-bit.zip Lean_Fasted_9428_nucleus_8-bit.zip Lean_Fasted_9428_mitochondria_instance_32-bit.zip \
         Lean_Fasted_9428_LD_8-bit.zip Lean_Fasted_9428_ER_8-bit.zip; do fetch "9428 Lean Fasted" "$f"; done
for f in Obese_fasted_8970_plasma_membrane_8-bit.zip Obese_Fasted_8970_nucleus_8-bit.zip Obese_fasted_8970_mitochondria_instance_32-bit.zip \
         Obese_Fasted_8970_LD_8-bit.zip Obese_Fasted_8970_ER_8-bit.zip; do fetch "8970 Obese Fasted" "$f"; done
ls -la "$out"
