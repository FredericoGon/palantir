import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

/** Runs the real `find` with `-print0`, then writes the two files that `-fprint0` and `-fprintf '%s\n'` would. */
const standIn = (find: string): string => String.raw`#!/usr/bin/perl
use strict;
use warnings;
my $find = '${find}';
my ($at) = grep { $ARGV[$_] eq '-fprint0' } 0 .. $#ARGV;
exec $find, @ARGV unless defined $at;
my (undef, $members, @rest) = splice @ARGV, $at;
my $sizes = $rest[3];
join(' ', @rest) eq "-type f -fprintf $sizes %s\\n" or die "find stand-in: unexpected arguments: @rest\n";
open my $listed, '-|', $find, @ARGV, '-print0' or die "find stand-in: $!\n";
open my $names, '>', $members or die "find stand-in: $members: $!\n";
open my $bytes, '>', $sizes or die "find stand-in: $sizes: $!\n";
local $/ = "\0";
while (my $path = <$listed>) {
  print $names $path;
  chomp $path;
  print $bytes -s _, "\n" if lstat $path and -f _;
}
close $names or die "find stand-in: $members: $!\n";
close $bytes or die "find stand-in: $sizes: $!\n";
close $listed or exit 1;
`;

/**
 * Lets the package cache's commands run where `find` isn't GNU's, as on macOS. Isengard runs them in a Linux sandbox,
 * but the tests' stand-in sandboxes run them on the host. A host with GNU `find` keeps using it.
 */
export default function setupFind(): (() => void) | undefined {
  const probe = spawnSync("find", [tmpdir(), "-maxdepth", "0", "-fprintf", "/dev/null", ""]);
  if (probe.status === 0) return undefined;
  const find = execFileSync("sh", ["-c", "command -v find"], { encoding: "utf8" }).trim();
  const bin = mkdtempSync(join(tmpdir(), "find-stand-in-"));
  writeFileSync(join(bin, "find"), standIn(find));
  chmodSync(join(bin, "find"), 0o755);
  const { PATH: path = "", COPYFILE_DISABLE: copyfile } = process.env;
  process.env.PATH = `${bin}${delimiter}${path}`;
  // Keeps macOS `tar` from adding a `._` entry for each file that has extended attributes.
  process.env.COPYFILE_DISABLE = "1";
  return () => {
    process.env.PATH = path;
    if (copyfile === undefined) delete process.env.COPYFILE_DISABLE;
    else process.env.COPYFILE_DISABLE = copyfile;
  };
}
