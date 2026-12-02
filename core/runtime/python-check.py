import importlib.util
import json
import os
from pathlib import Path
import sys
import types
import unittest


def load_module(name, source):
    spec = importlib.util.spec_from_file_location(name, source)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


def call_function(test):
    module_name = test["module"]
    # Matches normal script imports and supports both nested modules and packages.
    source = Path(*module_name.split(".")).with_suffix(".py")
    if not source.is_file():
        source = source.with_suffix("") / "__init__.py"
    if not source.is_file():
        raise ModuleNotFoundError(module_name)
    sys.path.insert(0, str(source.resolve().parent))
    if "." in module_name:
        importlib.import_module(module_name.rpartition(".")[0])
    module = load_module(module_name, source)
    function = getattr(module, test["methodName"])
    try:
        value = function(*test["arguments"])
    except Exception as error:
        classes = type(error).__mro__
        return {"exceptions": [name for cls in classes for name in
                               (cls.__name__, cls.__module__ + "." + cls.__qualname__)]}
    return {"value": value}


def run_unittest(source):
    try:
        code = compile(Path(source).read_bytes(), source, "exec")
    except SyntaxError as error:
        return {"configurationError": "unittest 테스트 코드 문법 오류 (" + str(error.lineno) + ")"}
    try:
        module = types.ModuleType("_classtime_tests")
        module.__file__ = source
        sys.modules[module.__name__] = module
        exec(code, module.__dict__)
        suite = unittest.defaultTestLoader.loadTestsFromModule(module)
    except Exception as error:
        print(str(error), file=sys.stderr)
        return {"passed": False}
    result = unittest.TextTestRunner().run(suite)
    return {"passed": result.testsRun > len(result.skipped) + len(result.expectedFailures)
                      and result.wasSuccessful()}


def main():
    token, mode, *args = sys.argv[1:]
    del sys.argv[1:]
    send, encode = sys.stdout.write, json.dumps
    test = json.load(sys.stdin) if mode == "method" else None
    sys.path.insert(0, os.getcwd())
    report = call_function(test) if mode == "method" else run_unittest(args[0])
    send("\n" + token + encode(report, ensure_ascii=True, allow_nan=False) + "\n")


if __name__ == "__main__":
    main()
