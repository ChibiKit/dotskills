#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
split — 큰 파이썬 파일을 실제로 쪼갠다. 잔소리가 아니라 실행이다.

선택 확장이다. modular-build 의 나머지는 이 파일과 파이썬(3.9 이상) 없이 돈다.

modular-build 는 임계를 넘은 파일을 알려주기만 했다. 알려주기만 하는 도구의 절감은 0 이다.
이 도구는 직접 옮긴다. 대신 세 가지를 지킨다.

  거부  기계가 의미 보존을 보장할 수 없는 형태는 손대지 않는다. 이유를 말하고 멈춘다.
  검증  옮긴 뒤 공개 심볼과 클래스별 메서드 집합이 원본과 같은지 대조한다. 코드는 원문 그대로 옮긴다.
  복구  쓰기 전에 원본을 백업하고, 실패하면 전부 되돌린다.

두 가지 방식을 쓴다.

  최상위 분할  서로 참조하지 않는 최상위 정의 묶음을 각각 별도 모듈로 옮긴다.
               연결 요소 경계에서만 자르므로 조각 사이에 import 가 생기지 않는다.
               순환 import 가 원천적으로 불가능하다.

  믹스인 분할  큰 클래스의 메서드 묶음을 믹스인으로 뺀다. 메서드끼리는 self 로 부르니
               조각 사이 import 가 필요 없다. 최상위 분할보다 오히려 안전하다.
               이름 맹글링(self.__x)을 쓰는 메서드는 옮기면 이름이 달라져 깨지므로 거부한다.

원본 파일은 재수출 shim 으로 남는다. 부르는 쪽은 아무것도 고치지 않아도 된다.

  python split.py plan   <file>            계획만 출력. 파일을 건드리지 않는다
  python split.py apply  <file> [--force]  실행 + 검증 + 실패 시 롤백
                                           --force: <이름>_parts/ 가 이미 있으면 그 폴더를 통째로 백업으로
                                           옮긴 뒤 새로 쓴다(없으면 무의미)
  python split.py revert <file> [--yes]    마지막 백업으로 원본을 되돌리고 <이름>_parts/ 를 백업으로 옮긴다.
                                           apply 뒤 조각·shim 을 손으로 고쳤으면 거부한다. --yes 면 그래도 진행

지우지 않는다. 치우는 <이름>_parts/ 는 언제나 옆의 .modular-build-backup/<UTC 시각>-<이름>_parts/ 로
옮기고 그 경로를 출력한다. apply 는 _parts/ 안에 .modular-build-manifest.json(쓴 파일 + sha256)을 남기고,
revert 는 그 매니페스트와 지금 내용을 대조한다.

종료 코드: 0 성공, 1 거부·쪼갤 경계 없음·검증 실패·_parts 가 이미 있음·쓰기 실패(되돌림)·백업 없음·
          revert 대상이 매니페스트와 다름(--yes 없이)·매니페스트 없음(--yes 없이), 2 사용법 오류·파일 없음.
"""

import ast
import hashlib
import io
import json
import os
import re
import shutil
import sys
import time

# 임계는 환경변수로 덮을 수 있다. 기본값은 modular-build 의 hard 800 과 짝을 이룬다 —
# 800 을 넘는 파일을 600 짜리 조각으로 나누면 모든 조각이 임계 아래로 내려간다.
BIG_CLASS = int(os.environ.get("SPLIT_BIG_CLASS", 600))    # 믹스인 분할 대상 클래스 크기
TARGET_PART = int(os.environ.get("SPLIT_TARGET", 600))     # 조각 하나의 목표 크기
MIN_PART = int(os.environ.get("SPLIT_MIN", 80))            # 이보다 작게 쪼개면 파일 수만 는다
MIN_METHODS = int(os.environ.get("SPLIT_MIN_METHODS", 4))  # 이보다 적은 메서드는 나누지 않는다
BACKUP_DIR = ".modular-build-backup"
MANIFEST = ".modular-build-manifest.json"
NL = "\n"


def read(path):
    with io.open(path, encoding="utf-8") as f:
        return f.read()


def write(path, text):
    d = os.path.dirname(path)
    if d:
        os.makedirs(d, exist_ok=True)
    with io.open(path, "w", encoding="utf-8", newline=NL) as f:
        f.write(text)


def header(orig):
    return ("# 이 파일은 modular-build 의 split 이 원본에서 기계적으로 옮긴 것이다." + NL
            + "# 코드는 원문 그대로다. 원본: " + orig + NL)


def node_span(node, prev_end, lines):
    """
    노드가 차지하는 줄 범위. 데코레이터와 앞에 붙은 주석까지 포함한다.
    주석을 앞 노드에 붙이면 설명이 설명 대상과 떨어진다.
    """
    start = node.lineno
    for d in getattr(node, "decorator_list", []):
        start = min(start, d.lineno)
    i = start - 1
    while i - 1 >= prev_end and lines[i - 1].strip().startswith("#"):
        i -= 1
    return i + 1, node.end_lineno


def slice_lines(lines, a, b):
    return NL.join(lines[a - 1:b])


def snake(name):
    s = re.sub(r"(.)([A-Z][a-z]+)", r"\1_\2", name)
    return re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", s).lower()


class NameUse(ast.NodeVisitor):
    def __init__(self):
        self.used = set()
        self.bound = set()

    def visit_Name(self, n):
        if isinstance(n.ctx, ast.Load):
            self.used.add(n.id)
        else:
            self.bound.add(n.id)


def used_names(node):
    v = NameUse()
    for child in ast.iter_child_nodes(node):
        v.visit(child)
    return v.used - v.bound


def has_mangling(node):
    for n in ast.walk(node):
        if isinstance(n, ast.Attribute) and n.attr.startswith("__") and not n.attr.endswith("__"):
            return True
        if isinstance(n, ast.Name) and n.id.startswith("__") and not n.id.endswith("__"):
            return True
    return False


def defined_name(node):
    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
        return node.name
    if isinstance(node, ast.Assign):
        ns = [t.id for t in node.targets if isinstance(t, ast.Name)]
        return ns[0] if len(ns) == 1 else None
    if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
        return node.target.id
    return None


def is_main_guard(node):
    """`if __name__ == "__main__":` 블록. 스크립트로 실행될 때만 도는 코드다."""
    if not isinstance(node, ast.If):
        return False
    test = node.test
    return (isinstance(test, ast.Compare)
            and isinstance(test.left, ast.Name) and test.left.id == "__name__"
            and len(test.comparators) == 1
            and isinstance(test.comparators[0], ast.Constant)
            and test.comparators[0].value == "__main__")


def bound_names(node):
    """노드가 모듈 이름공간에 묶는 이름. try/except 안의 조건부 정의까지 본다."""
    out = set()
    nm = defined_name(node)
    if nm:
        out.add(nm)
    if isinstance(node, (ast.Import, ast.ImportFrom)):
        for a in node.names:
            out.add(a.asname or a.name.split(".")[0])
    if isinstance(node, (ast.If, ast.Try)):
        for child in ast.walk(node):
            if child is node:
                continue
            if isinstance(child, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
                out.add(child.name)
            elif isinstance(child, (ast.Import, ast.ImportFrom)):
                for a in child.names:
                    out.add(a.asname or a.name.split(".")[0])
            elif isinstance(child, ast.Assign):
                out |= {x.id for x in child.targets if isinstance(x, ast.Name)}
    return {x for x in out if x != "*"}


# ---------------------------------------------------------------- 계획
def build_plan(path):
    src = read(path)
    lines = src.split(NL)
    total = len(lines)
    refusals = []

    try:
        mod = ast.parse(src)
    except SyntaxError as e:
        return {"ok": False, "file": path, "total": total, "refusals": ["파싱 실패: " + str(e)]}

    common_nodes, defs, main_guards = [], [], []
    spans, prev_end = {}, 0
    for node in mod.body:
        a, b = node_span(node, prev_end, lines)
        spans[id(node)] = (a, b)
        prev_end = b
        if is_main_guard(node):
            main_guards.append(node)
        elif isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.ClassDef)):
            defs.append(node)
        else:
            common_nodes.append(node)

    dups = sorted({d.name for d in defs if sum(1 for x in defs if x.name == d.name) > 1})
    if dups:
        refusals.append("같은 이름의 최상위 정의가 여러 번 나온다: " + ", ".join(dups))
        return {"ok": False, "file": path, "total": total, "refusals": refusals}

    # 모듈 실행 시점에 필요한 정의는 옮기지 않는다.
    #
    # `LAYER23_TRAIN_END_TS_DEFAULT = _read_layer23_train_end_ts()` 처럼 모듈 수준 대입이
    # 함수를 부르면 그 함수는 대입보다 먼저 정의돼 있어야 한다. 이런 정의를 원래 순서 그대로
    # _common 에 남기면 성립한다. 처음에는 이 형태를 거부했는데, 그러면 가장 큰 파일 두 개가
    # 통째로 막혔다. 참조를 따라가 옮기지 않을 것만 골라내는 편이 맞다.
    by_name = {d.name: d for d in defs}
    pinned, frontier = set(), set()
    for n in common_nodes:
        frontier |= used_names(n) & set(by_name)
    while frontier:
        nm = frontier.pop()
        if nm in pinned:
            continue
        pinned.add(nm)
        frontier |= (used_names(by_name[nm]) & set(by_name)) - pinned

    common_nodes += [by_name[n] for n in pinned]
    common_nodes.sort(key=lambda n: spans[id(n)][0])
    movable = [d for d in defs if d.name not in pinned]

    parts, handled = [], set()
    for d in movable:
        if not isinstance(d, ast.ClassDef):
            continue
        a, b = spans[id(d)]
        if b - a + 1 < BIG_CLASS:
            continue
        groups, keep, why = plan_class(d, lines, (a, b))
        if why:
            refusals.append("클래스 `" + d.name + "`: " + why)
            continue
        if not groups:
            continue
        handled.add(id(d))
        parts.append({"kind": "class", "cls": d.name, "groups": groups, "keep": keep,
                      "bases": [ast.unparse(x) for x in d.bases]
                               + [ast.unparse(k) for k in d.keywords],
                      "decorators": [ast.unparse(x) for x in d.decorator_list]})

    rest = [d for d in movable if id(d) not in handled]
    for comp in components(rest):
        size = sum(spans[id(x)][1] - spans[id(x)][0] + 1 for x in comp)
        parts.append({"kind": "module", "names": [x.name for x in comp],
                      "spans": [spans[id(x)] for x in comp], "size": size})

    common_names = sorted({x for n in common_nodes for x in bound_names(n)})
    return {"ok": True, "file": path, "total": total, "refusals": refusals,
            "common": [spans[id(n)] for n in common_nodes],
            "common_names": common_names,
            "guards": [spans[id(n)] for n in main_guards],
            "uses_file": "__file__" in src,
            "parts": parts}


def components(defs):
    """서로 참조하는 정의를 한 덩어리로 묶는다. 덩어리 사이에는 참조가 없다."""
    if not defs:
        return []
    names = {d.name for d in defs}
    parent = {d.name: d.name for d in defs}

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    for d in defs:
        for u in used_names(d):
            if u in names and u != d.name:
                ra, rb = find(d.name), find(u)
                if ra != rb:
                    parent[rb] = ra

    buckets = {}
    for d in defs:
        buckets.setdefault(find(d.name), []).append(d)
    return [sorted(v, key=lambda x: x.lineno) for v in buckets.values()]


def plan_class(cls, lines, span):
    """클래스 메서드를 믹스인 묶음으로 나눈다 → (묶음들, 본체에 남길 멤버, 거부 사유)"""
    movable, keep, prev = [], [], span[0]
    for node in cls.body:
        a, b = node_span(node, prev, lines)
        prev = b
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
            if node.name.startswith("__") and node.name.endswith("__"):
                keep.append((node.name, a, b))
                continue
            if has_mangling(node):
                return None, None, ("메서드 `" + node.name + "` 이 이름 맹글링을 쓴다 — "
                                    "옮기면 이름이 달라져 깨진다")
            deco = " ".join(ast.unparse(x) for x in node.decorator_list)
            if cls.name in used_names(node) or cls.name in deco:
                keep.append((node.name, a, b))
                continue
            movable.append((node.name, a, b))
        else:
            keep.append((defined_name(node) or "", a, b))

    if len(movable) < MIN_METHODS:
        return [], keep, None

    # 원래 순서를 지키며 목표 크기로 자른다. MRO 가 선언 순서를 따르므로 순서 보존이 중요하다.
    groups, cur, size = [], [], 0
    for item in movable:
        cur.append(item)
        size += item[2] - item[1] + 1
        if size >= TARGET_PART:
            groups.append(cur)
            cur, size = [], 0
    if cur:
        if groups and size < MIN_PART:
            groups[-1].extend(cur)
        else:
            groups.append(cur)
    return (groups if len(groups) > 1 else []), keep, None


# ---------------------------------------------------------------- 코드 생성
def file_preamble(orig, uses_file):
    """
    `__file__` 을 원본 파일 경로로 되돌린다.

    조각은 원본보다 한 단계 깊은 디렉터리에 놓인다. 그대로 두면
    `Path(__file__).parent.parent.parent` 같은 코드가 다른 경로를 가리킨다.
    이 프로젝트의 800줄 초과 파일 37개 중 19개가 `__file__` 을 쓴다 — 그냥 거부하면
    절반이 막힌다. 값을 원래대로 묶어 주면 의미가 그대로 보존된다.
    """
    if not uses_file:
        return ""
    return ("import os as _mb_o" + NL
            + "__file__ = _mb_o.path.join(_mb_o.path.dirname(_mb_o.path.dirname("
            + "_mb_o.path.abspath(__file__))), " + json.dumps(orig) + ")" + NL
            + "del _mb_o" + NL + NL)


def common_import(common_names):
    line = "from ._common import *  # noqa: F401,F403" + NL
    if common_names:
        line += "from ._common import " + ", ".join(common_names) + "  # noqa: F401" + NL
    return line


def shim_import(base, pkg, public, inside_pkg):
    """
    shim 의 import 구문.

    패키지 안의 파일은 상대 import 로 가져와야 하는데, 같은 파일을 `python x.py` 로 직접
    실행하면 부모 패키지가 없어 상대 import 가 죽는다. 원본은 스크립트로도 돌았으니 그대로
    깨지면 회귀다 — 이 프로젝트의 800줄 초과 파일 37개 중 21개가 __main__ 가드를 가진
    실행 진입점이다. 두 형태를 모두 두고 먼저 되는 쪽을 쓴다.
    """
    names = "".join("    " + n + "," + NL for n in public)
    absolute = ("from " + pkg + " import *  # noqa: F401,F403" + NL
                + "from " + pkg + " import (" + NL + names + ")  # noqa: F401" + NL)
    if not inside_pkg:
        return absolute
    relative = ("from " + base + " import *  # noqa: F401,F403" + NL
                + "from " + base + " import (" + NL + names + ")  # noqa: F401" + NL)
    return ("try:" + NL
            + "".join("    " + l + NL for l in relative.rstrip(NL).split(NL))
            + "except ImportError:  # `python 이파일.py` 처럼 패키지 밖에서 직접 실행한 경우" + NL
            + "".join("    " + l + NL for l in absolute.rstrip(NL).split(NL)))


def emit(path, plan):
    lines = read(path).split(NL)
    d = os.path.dirname(path)
    stem = os.path.splitext(os.path.basename(path))[0]
    pkg = stem + "_parts"
    pkg_dir = os.path.join(d, pkg)
    inside_pkg = os.path.exists(os.path.join(d, "__init__.py"))
    base = ("." + pkg) if inside_pkg else pkg
    orig = os.path.basename(path)
    pre = file_preamble(orig, plan.get("uses_file", False))
    ci = pre + common_import(plan["common_names"])
    files = {}

    files[os.path.join(pkg_dir, "_common.py")] = (
        header(orig) + "# 원본의 import·모듈 수준 정의와, 실행 순서에 묶여 옮길 수 없는 정의다." + NL
        + pre + NL
        + NL.join(slice_lines(lines, a, b) for a, b in plan["common"]) + NL)

    exported, part_mods = [], []
    for p in plan["parts"]:
        if p["kind"] == "module":
            name = snake(p["names"][0])
            body = (NL + NL).join(slice_lines(lines, a, b) for a, b in p["spans"])
            files[os.path.join(pkg_dir, name + ".py")] = header(orig) + ci + NL + body + NL
            exported.extend(p["names"])
            part_mods.append((name, p["names"]))
            continue

        cls = p["cls"]
        cs = snake(cls)
        mixins = []
        for i, g in enumerate(p["groups"]):
            mname = cs + "_part" + str(i + 1)
            mix = "_" + cls + "Part" + str(i + 1) + "Mixin"
            body = (NL + NL).join(slice_lines(lines, a, b) for _, a, b in g)
            files[os.path.join(pkg_dir, mname + ".py")] = (
                header(orig)
                + "# `" + cls + "` 의 메서드 " + str(len(g)) + "개. 메서드끼리는 self 로 부르므로"
                + " 조각 사이 import 가 없다." + NL
                + ci + NL + "class " + mix + ":" + NL + body + NL)
            mixins.append((mname, mix))

        keep_body = (NL + NL).join(slice_lines(lines, a, b) for _, a, b in p["keep"]) or "    pass"
        allbases = [m for _, m in mixins] + p["bases"]
        deco = "".join("@" + x + NL for x in p["decorators"])
        files[os.path.join(pkg_dir, cs + ".py")] = (
            header(orig)
            + "# `" + cls + "` 본체. 메서드 대부분은 믹스인에 있다." + NL
            + "# 믹스인이 원래 기반 클래스보다 앞에 와야 재정의가 원본과 같은 순서로 해석된다." + NL
            + ci
            + "".join("from ." + m + " import " + x + NL for m, x in mixins)
            + NL + deco + "class " + cls + "(" + ", ".join(allbases) + "):" + NL + keep_body + NL)
        exported.append(cls)
        part_mods.append((cs, [cls]))

    public = sorted(set(exported) | set(plan["common_names"]))
    files[os.path.join(pkg_dir, "__init__.py")] = (
        header(orig) + ci
        + "".join("from ." + m + " import " + ", ".join(ns) + NL for m, ns in part_mods)
        + NL + "__all__ = " + json.dumps(public, ensure_ascii=False) + NL)

    files[path] = (
        "# 원본 " + orig + " 는 " + str(plan["total"]) + "줄이었다. modular-build 의 split 이" + NL
        + "# " + pkg + "/ 로 쪼갰고, 이 파일은 같은 이름을 그대로 내보내는 shim 이다." + NL
        + "# 부르는 쪽은 고칠 것이 없다. 되돌리려면: split.py revert <이 파일>" + NL + NL
        + shim_import(base, pkg, public, inside_pkg) + NL
        + "__all__ = " + json.dumps(public, ensure_ascii=False) + NL
        + ("".join(NL + NL + "# 스크립트로 실행될 때만 도는 블록이다. 실행되는 파일이 여기이므로"
                   + NL + "# 원본과 같은 의미를 가지려면 이 자리에 있어야 한다." + NL
                   + slice_lines(lines, a, b) + NL for a, b in plan.get("guards", []))))
    return files, pkg_dir


# ---------------------------------------------------------------- 검증
def surface(src):
    """파일이 정의하는 최상위 이름과, 클래스별 메서드 집합."""
    mod = ast.parse(src)
    names, methods = set(), {}
    for n in mod.body:
        nm = defined_name(n)
        if nm:
            names.add(nm)
        if isinstance(n, ast.ClassDef):
            methods[n.name] = {m.name for m in n.body
                               if isinstance(m, (ast.FunctionDef, ast.AsyncFunctionDef))}
    return names, methods


def origin_class(generated_name):
    """`_FooPart2Mixin` → `Foo`. 믹스인 메서드를 원래 클래스 몫으로 되돌려 세기 위해서다."""
    m = re.match(r"^_(.+)Part\d+Mixin$", generated_name)
    return m.group(1) if m else generated_name


def verify(orig_src, files, path):
    problems = []
    for p, text in files.items():
        try:
            compile(text, p, "exec")
        except SyntaxError as e:
            problems.append(os.path.basename(p) + ": 문법 오류 " + str(e.lineno) + "줄 — " + str(e.msg))
    if problems:
        return problems

    before_names, before_methods = surface(orig_src)
    after_names, after_methods = set(), {}
    for p, text in files.items():
        if p == path:
            continue
        ns, ms = surface(text)
        after_names |= ns
        for cls, mset in ms.items():
            after_methods.setdefault(origin_class(cls), set()).update(mset)

    lost = before_names - after_names
    if lost:
        problems.append("사라진 최상위 이름: " + ", ".join(sorted(lost)))

    for cls, mset in before_methods.items():
        missing = mset - after_methods.get(cls, set())
        if missing:
            problems.append("클래스 `" + cls + "` 에서 사라진 메서드 " + str(len(missing))
                            + "개: " + ", ".join(sorted(missing)[:6]))

    moved = sum(len(t.split(NL)) for p, t in files.items() if p != path)
    if moved < len(orig_src.split(NL)) * 0.9:
        problems.append("옮긴 줄 수가 원본의 90% 미만이다 (" + str(moved) + ")")
    return problems


def piece_count(plan):
    """실제로 만들어질 조각 파일 수. 클래스 하나가 믹스인 여러 개로 갈리면 그만큼 센다."""
    n = 0
    for p in plan["parts"]:
        n += 1 if p["kind"] == "module" else len(p["groups"]) + 1
    return n


# ---------------------------------------------------------------- 백업·매니페스트
def utc_stamp():
    return time.strftime("%Y%m%dT%H%M%SZ", time.gmtime())


def stash_dir(pkg_dir, suffix=""):
    """
    폴더를 지우지 않고 옆의 .modular-build-backup/<UTC 시각>-<이름>[suffix]/ 로 옮긴다. 옮긴 경로를 돌려준다.

    rmtree 로 치우던 판에서 apply 뒤 손으로 고친 조각이 revert 한 번에 사라졌다. 조각은 원본에
    없는 편집을 담을 수 있으므로 어떤 경로로도 영구 삭제하지 않는다.
    """
    bdir = os.path.join(os.path.dirname(pkg_dir), BACKUP_DIR)
    os.makedirs(bdir, exist_ok=True)
    name = utc_stamp() + "-" + os.path.basename(pkg_dir) + suffix
    dest, n = os.path.join(bdir, name), 1
    while os.path.exists(dest):
        n += 1
        dest = os.path.join(bdir, name + "-" + str(n))
    shutil.move(pkg_dir, dest)
    return dest


def sha256_file(p):
    h = hashlib.sha256()
    with open(p, "rb") as f:
        for chunk in iter(lambda: f.read(65536), b""):
            h.update(chunk)
    return h.hexdigest()


def write_manifest(path, pkg_dir, written):
    """apply 가 쓴 파일과 sha256. 키는 _parts/ 기준 상대 경로, shim 은 "../<원본 이름>"."""
    files = {}
    for p in written:
        files[os.path.relpath(p, pkg_dir).replace(os.sep, "/")] = sha256_file(p)
    data = {"tool": "modular-build split", "source": os.path.basename(path),
            "created": utc_stamp(), "files": files}
    write(os.path.join(pkg_dir, MANIFEST), json.dumps(data, ensure_ascii=False, indent=2) + NL)


def manifest_changes(pkg_dir):
    """매니페스트와 다른 파일 목록. 매니페스트를 못 읽으면 None."""
    try:
        files = json.loads(read(os.path.join(pkg_dir, MANIFEST)))["files"]
    except (OSError, ValueError, KeyError, TypeError):
        return None
    changed = []
    for rel, digest in sorted(files.items()):
        p = os.path.normpath(os.path.join(pkg_dir, rel))
        if not os.path.isfile(p):
            changed.append("사라짐  " + rel)
        elif sha256_file(p) != digest:
            changed.append("고쳐짐  " + rel)
    known = {os.path.normpath(os.path.join(pkg_dir, r)) for r in files}
    for root, dirs, names in os.walk(pkg_dir):
        dirs[:] = [d for d in dirs if d != "__pycache__"]
        for nm in names:
            p = os.path.normpath(os.path.join(root, nm))
            if nm == MANIFEST and root == pkg_dir:
                continue
            if p not in known:
                changed.append("추가됨  " + os.path.relpath(p, pkg_dir).replace(os.sep, "/"))
    return changed


# ---------------------------------------------------------------- 명령
def cmd_plan(path):
    plan = build_plan(path)
    print(path + "  " + str(plan.get("total", 0)) + "줄")
    if not plan["ok"]:
        print(NL + "거부:")
        for r in plan["refusals"]:
            print("  " + r)
        return 1
    for r in plan["refusals"]:
        print("  건너뜀: " + r)
    if piece_count(plan) < 2:
        print(NL + "쪼갤 경계가 없다. 정의가 하나이거나 전부 서로 얽혀 있다.")
        return 1
    print(NL + "조각 " + str(len(plan["parts"])) + "개:")
    for p in plan["parts"]:
        if p["kind"] == "module":
            more = " 외 " + str(len(p["names"]) - 5) if len(p["names"]) > 5 else ""
            print("  [최상위] " + str(p["size"]).rjust(5) + "줄  " + ", ".join(p["names"][:5]) + more)
        else:
            print("  [믹스인] 클래스 " + p["cls"] + " → 조각 " + str(len(p["groups"]))
                  + "개, 본체에 " + str(len(p["keep"])) + "개 남김")
            for i, g in enumerate(p["groups"]):
                size = sum(b - a + 1 for _, a, b in g)
                print("      part" + str(i + 1) + "  " + str(size).rjust(5) + "줄  메서드 " + str(len(g)) + "개")
    return 0


def cmd_apply(path, force=False):
    plan = build_plan(path)
    if not plan["ok"]:
        print("거부:")
        for r in plan["refusals"]:
            print("  " + r)
        return 1
    if piece_count(plan) < 2:
        print("쪼갤 경계가 없다.")
        return 1

    orig = read(path)
    files, pkg_dir = emit(path, plan)

    problems = verify(orig, files, path)
    if problems:
        print("검증 실패. 아무것도 쓰지 않았다:")
        for p in problems:
            print("  " + p)
        return 1

    if os.path.exists(pkg_dir) and not force:
        print(pkg_dir + " 가 이미 있다. 덮어쓰려면 --force")
        return 1

    bdir = os.path.join(os.path.dirname(path), BACKUP_DIR)
    os.makedirs(bdir, exist_ok=True)
    backup = os.path.join(bdir, os.path.basename(path) + "." + time.strftime("%Y%m%d-%H%M%S"))
    shutil.copy2(path, backup)

    # --force 라도 기존 _parts/ 를 덮어쓰지 않는다. 통째로 백업으로 옮긴 뒤 새로 쓴다.
    old_parts = None
    if os.path.exists(pkg_dir):
        old_parts = stash_dir(pkg_dir)
        print("기존 " + os.path.basename(pkg_dir) + "/ 를 백업으로 옮겼다: " + old_parts)

    # 시험 전용: 이 이름의 파일을 쓰는 순간 실패시켜 롤백 경로를 검사한다.
    fail_at = os.environ.get("SPLIT_TEST_FAIL_WRITE")
    try:
        for p, text in files.items():
            if fail_at and os.path.basename(p) == fail_at:
                raise OSError("SPLIT_TEST_FAIL_WRITE=" + fail_at)
            write(p, text)
        write_manifest(path, pkg_dir, list(files))
    except Exception as e:
        shutil.copy2(backup, path)
        print("쓰기 실패, 되돌렸다: " + str(e))
        print("  원본 복원: " + backup + " → " + path)
        if os.path.exists(pkg_dir):
            try:
                print("  반쯤 쓴 조각은 백업으로 옮겼다: " + stash_dir(pkg_dir, "-failed"))
            except Exception as e2:
                print("  반쯤 쓴 조각을 옮기지 못해 그대로 뒀다(" + str(e2) + "): " + pkg_dir)
        if old_parts and not os.path.exists(pkg_dir):
            try:
                shutil.copytree(old_parts, pkg_dir)
                print("  기존 조각 복원: " + old_parts + " → " + pkg_dir + " (백업 사본은 남겨 둔다)")
            except Exception as e3:
                print("  기존 조각을 복원하지 못했다(" + str(e3) + "). 백업에 남아 있다: " + old_parts)
        return 1

    print("분할 완료: " + path)
    print("  원본 " + str(plan["total"]) + "줄 → shim " + str(len(files[path].split(NL))) + "줄")
    for p in sorted(files):
        if p != path:
            print("  " + os.path.relpath(p, os.path.dirname(path)).replace(os.sep, "/")
                  + "  " + str(len(files[p].split(NL))).rjust(5) + "줄")
    print(NL + "백업: " + os.path.relpath(backup, os.path.dirname(path)).replace(os.sep, "/"))
    print("되돌리려면: split.py revert " + path)
    print(NL + "검증한 것: 문법, 최상위 이름 집합, 클래스별 메서드 집합, 옮긴 줄 수.")
    print("검증하지 않은 것: 런타임 동작. 테스트를 돌려 확인하라.")
    if any(p["kind"] == "class" for p in plan["parts"]):
        print("바뀐 것: 클래스의 MRO 에 믹스인이 들어간다. __mro__ 나 __bases__ 를 직접 보는"
              " 코드가 있으면 결과가 달라진다.")
    return 0


def cmd_revert(path, yes=False):
    bdir = os.path.join(os.path.dirname(path), BACKUP_DIR)
    base = os.path.basename(path)
    cands = sorted(f for f in os.listdir(bdir)
                   if f.startswith(base + ".") and os.path.isfile(os.path.join(bdir, f))) \
        if os.path.isdir(bdir) else []
    if not cands:
        print("백업이 없다.")
        return 1
    latest = os.path.join(bdir, cands[-1])
    pkg_dir = os.path.join(os.path.dirname(path), os.path.splitext(base)[0] + "_parts")

    # apply 뒤 손으로 고친 조각이 있으면 묻지 않고 치우지 않는다.
    if os.path.isdir(pkg_dir) and not yes:
        changes = manifest_changes(pkg_dir)
        if changes is None:
            print("거부: " + pkg_dir + " 에 " + MANIFEST + " 가 없다 — apply 뒤 고쳤는지 확인할 수 없다.")
            print("그래도 되돌리려면 --yes (조각 폴더는 지우지 않고 " + BACKUP_DIR + "/ 로 옮긴다).")
            return 1
        if changes:
            print("거부: apply 뒤 바뀐 파일이 " + str(len(changes)) + "개 있다:")
            for c in changes:
                print("  " + c)
            print("되돌리면 원본이 이 편집을 담지 않는다. 그래도 진행하려면 --yes"
                  " (조각 폴더는 지우지 않고 " + BACKUP_DIR + "/ 로 옮긴다).")
            return 1

    if os.path.isdir(pkg_dir):
        # shim 도 함께 남긴다. 조각 폴더로 옮긴 뒤 그 안에 사본을 둔다.
        moved = stash_dir(pkg_dir)
        shutil.copy2(path, os.path.join(moved, base + ".shim"))
        print("조각 폴더를 백업으로 옮겼다(삭제하지 않음): " + moved)
    else:
        # 덮어쓸 지금 파일도 남긴다. 이름이 <원본>. 로 시작하지 않아야 다음 revert 의 후보가 되지 않는다.
        keep = os.path.join(bdir, utc_stamp() + "-" + base + ".before-revert")
        shutil.copy2(path, keep)
        print("덮어쓰기 전 파일을 남겼다: " + keep)
    shutil.copy2(latest, path)
    print("되돌렸다: " + latest + " → " + path)
    return 0


def main(argv):
    if len(argv) < 3:
        print(__doc__.strip())
        return 2
    cmd, path = argv[1], os.path.abspath(argv[2])
    if not os.path.isfile(path):
        print("파일이 없다: " + path)
        return 2
    if cmd == "plan":
        return cmd_plan(path)
    if cmd == "apply":
        return cmd_apply(path, "--force" in argv)
    if cmd == "revert":
        return cmd_revert(path, "--yes" in argv)
    print("명령: plan | apply | revert")
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
