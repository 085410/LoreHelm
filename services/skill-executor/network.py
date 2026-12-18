#!/usr/bin/env python3
"""Refuse a Sandbox engine launch outside a loopback-only private network namespace."""
import os
import socket
import sys

host = os.stat('/proc/1/ns/net').st_ino
current = os.stat('/proc/self/ns/net').st_ino
if current == host:
    sys.exit('REFUSED: Sandbox Docker must not run in the host network namespace')
devices = {name for _, name in socket.if_nameindex()}
if devices != {'lo'}:
    sys.exit('REFUSED: Sandbox engine namespace must initially contain only loopback: ' + str(sorted(devices)))
print('Sandbox engine private network namespace verified', flush=True)
