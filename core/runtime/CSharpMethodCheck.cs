using System;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Text.Json;

internal static class ClassTimeMethodCheck
{
    private static readonly JsonSerializerOptions JsonOptions = new() { IncludeFields = true };

    private static object ConvertArgument(JsonElement value, Type type)
    {
        if (value.ValueKind == JsonValueKind.Null && type.IsValueType && Nullable.GetUnderlyingType(type) == null)
            throw new JsonException();
        return value.Deserialize(type, JsonOptions);
    }

    private static object Call(Assembly assembly, JsonElement test)
    {
        var type = assembly.GetType(test.GetProperty("className").GetString(), throwOnError: true);
        var name = test.GetProperty("methodName").GetString();
        var isStatic = test.GetProperty("isStatic").GetBoolean();
        var arguments = test.GetProperty("arguments").EnumerateArray().ToArray();
        var flags = BindingFlags.Public | (isStatic ? BindingFlags.Static | BindingFlags.FlattenHierarchy : BindingFlags.Instance);
        MethodInfo selected = null;
        object[] parameters = null;
        foreach (var method in type.GetMethods(flags))
        {
            if (method.Name != name || method.ContainsGenericParameters) continue;
            var signature = method.GetParameters();
            if (signature.Length != arguments.Length || signature.Any(parameter => parameter.ParameterType.IsByRef)) continue;
            object[] converted;
            try
            {
                converted = signature.Select((parameter, index) => ConvertArgument(arguments[index], parameter.ParameterType)).ToArray();
            }
            catch (JsonException) { continue; }
            catch (NotSupportedException) { continue; }
            if (selected != null) throw new AmbiguousMatchException("메서드 오버로드를 하나로 결정할 수 없습니다.");
            selected = method;
            parameters = converted;
        }
        if (selected == null) throw new MissingMethodException(type.FullName, name);
        var instance = isStatic ? null : Activator.CreateInstance(type);
        try { return new { value = selected.Invoke(instance, parameters) }; }
        catch (TargetInvocationException error) when (error.InnerException != null)
        {
            var exceptions = new System.Collections.Generic.List<string>();
            for (var parent = error.InnerException.GetType(); parent != null; parent = parent.BaseType)
            {
                exceptions.Add(parent.Name);
                exceptions.Add(parent.FullName);
            }
            return new { exceptions };
        }
    }

    public static int Main(string[] args)
    {
        Console.InputEncoding = Console.OutputEncoding = new UTF8Encoding(false);
        var output = Console.Out;
        try
        {
            using var test = JsonDocument.Parse(Console.In.ReadToEnd());
            var assembly = Assembly.LoadFrom(System.IO.Path.GetFullPath(args[0]));
            var result = Call(assembly, test.RootElement);
            output.WriteLine("\n" + args[1] + JsonSerializer.Serialize(result, JsonOptions));
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.Message);
            return 1;
        }
    }
}
