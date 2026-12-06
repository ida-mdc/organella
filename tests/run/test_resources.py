"""What a run records of its cost when the machine does not offer everything: no memory size, no affinity mask, no ``resource`` module."""
import os
import time

from organella.run import resources


def test_memory_is_unknown_when_the_system_does_not_say(monkeypatch):
    monkeypatch.setattr(os, "sysconf", lambda name: (_ for _ in ()).throw(ValueError(name)))
    assert resources.physical_memory() is None


def test_cores_fall_back_to_the_count_of_the_machine(monkeypatch):
    monkeypatch.delattr(os, "sched_getaffinity")
    monkeypatch.setattr(os, "cpu_count", lambda: 6)
    assert resources._cores() == 6
    monkeypatch.setattr(os, "cpu_count", lambda: None)
    assert resources._cores() == 1


def test_without_the_resource_module_cpu_is_this_process_and_peak_memory_is_unknown(monkeypatch):
    monkeypatch.setattr(resources, "resource", None)
    cpu, peak = resources._usage()
    assert peak is None and abs(cpu - time.process_time()) < 1


def test_peak_memory_is_in_bytes_on_every_platform(monkeypatch):
    class Usage:
        ru_utime, ru_stime, ru_maxrss = 1.0, 0.5, 2048

    class Fake:
        RUSAGE_SELF, RUSAGE_CHILDREN = 0, 1

        @staticmethod
        def getrusage(who):
            return Usage

    monkeypatch.setattr(resources, "resource", Fake)
    monkeypatch.setattr(resources.sys, "platform", "linux")
    assert resources._usage() == (3.0, 2048 * 1024)       # kilobytes on Linux
    monkeypatch.setattr(resources.sys, "platform", "darwin")
    assert resources._usage() == (3.0, 2048)              # bytes on macOS
