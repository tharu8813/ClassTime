using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

const int ResultLimit = 200;
var jsonOptions = new JsonSerializerOptions { PropertyNamingPolicy = JsonNamingPolicy.CamelCase };
var runtimeReferences = Directory.GetFiles(RuntimeEnvironment.GetRuntimeDirectory(), "*.dll")
    .Select(path => MetadataReference.CreateFromFile(path)).ToArray();
string? requestLine;
while ((requestLine = Console.ReadLine()) is not null)
{
    var requestId = 0;
    try
    {
        using var request = JsonDocument.Parse(requestLine);
        var root = request.RootElement;
        requestId = root.GetProperty("id").GetInt32();
        var source = root.GetProperty("source").GetString() ?? "";
        var offset = Math.Clamp(root.GetProperty("offset").GetInt32(), 0, source.Length);
        var prefix = root.GetProperty("prefix").GetString() ?? "";
        var references = runtimeReferences.ToList();
        foreach (var reference in root.GetProperty("references").EnumerateArray())
        {
            var path = reference.GetString();
            if (path is not null && File.Exists(path)) references.Add(MetadataReference.CreateFromFile(path));
        }
        var options = new CSharpParseOptions(LanguageVersion.Preview);
        var tree = CSharpSyntaxTree.ParseText(source, options);
        var implicitUsings = CSharpSyntaxTree.ParseText(
            "global using global::System; global using global::System.Collections.Generic; " +
            "global using global::System.IO; global using global::System.Linq; global using global::System.Net.Http; " +
            "global using global::System.Threading; global using global::System.Threading.Tasks;", options);
        var compilation = CSharpCompilation.Create("ClassTimeCompletion", [tree, implicitUsings], references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true));
        var model = compilation.GetSemanticModel(tree, ignoreAccessibility: false);
        var syntaxRoot = tree.GetRoot();
        var token = syntaxRoot.FindToken(offset > 0 ? offset - 1 : offset);
        var access = token.Parent?.AncestorsAndSelf().OfType<MemberAccessExpressionSyntax>()
            .FirstOrDefault(node => node.OperatorToken.SpanStart < offset && node.Expression.SpanStart < offset);
        IEnumerable<ISymbol> symbols;
        var staticContext = false;
        if (access is not null)
        {
            var expression = access.Expression;
            var targetSymbol = model.GetSymbolInfo(expression).Symbol;
            if (targetSymbol is INamespaceSymbol targetNamespace)
                symbols = targetNamespace.GetMembers();
            else
            {
                var targetType = model.GetTypeInfo(expression).Type ?? targetSymbol as ITypeSymbol;
                symbols = targetType is null ? [] : model.LookupSymbols(offset, container: targetType, includeReducedExtensionMethods: true);
                staticContext = targetSymbol is ITypeSymbol;
            }
        }
        else
        {
            symbols = model.LookupSymbols(offset).Concat(model.LookupNamespacesAndTypes(offset));
        }
        var items = symbols.Where(symbol => symbol.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
            .Where(symbol => symbol.Kind is not SymbolKind.Alias and not SymbolKind.RangeVariable)
            .Where(symbol => symbol.DeclaredAccessibility is Accessibility.Public or Accessibility.ProtectedOrInternal
                or Accessibility.Protected or Accessibility.NotApplicable
                || SymbolEqualityComparer.Default.Equals(symbol.ContainingAssembly, compilation.Assembly))
            .Where(symbol => !staticContext || symbol.IsStatic || symbol is INamespaceSymbol)
            .Select(ToItem)
            .Where(item => item is not null)
            .Cast<Completion>()
            .GroupBy(item => item.Label, StringComparer.Ordinal)
            .Select(group => group.First())
            .Take(ResultLimit)
            .ToArray();
        Console.WriteLine(JsonSerializer.Serialize(new { id = requestId, items }, jsonOptions));
    }
    catch (Exception error)
    {
        Console.WriteLine(JsonSerializer.Serialize(new { id = requestId, error = error.Message, items = Array.Empty<Completion>() }, jsonOptions));
    }
}

static Completion? ToItem(ISymbol symbol)
{
    var kind = symbol switch
    {
        IMethodSymbol method when method.MethodKind == MethodKind.Ordinary || method.MethodKind == MethodKind.ReducedExtension
            => "Method",
        IPropertySymbol => "Property",
        IFieldSymbol field when field.IsConst => "Constant",
        IFieldSymbol => "Field",
        IEventSymbol => "Event",
        INamedTypeSymbol type when type.TypeKind == TypeKind.Interface => "Interface",
        INamedTypeSymbol type when type.TypeKind == TypeKind.Enum => "Enum",
        INamedTypeSymbol type when type.TypeKind == TypeKind.Struct => "Struct",
        INamedTypeSymbol => "Class",
        INamespaceSymbol => "Module",
        ILocalSymbol or IParameterSymbol => "Variable",
        _ => null
    };
    if (kind is null) return null;
    var label = symbol.Name;
    var insertText = label;
    var isSnippet = false;
    if (symbol is IMethodSymbol methodSymbol)
    {
        var parameters = methodSymbol.Parameters;
        label = $"{methodSymbol.Name}({string.Join(", ", parameters.Select(parameter => parameter.Name))})";
        insertText = parameters.Length == 0 ? $"{methodSymbol.Name}()" : $"{methodSymbol.Name}(${{1:{parameters[0].Name}}})";
        isSnippet = true;
    }
    return new Completion(label, symbol.ToDisplayString(SymbolDisplayFormat.MinimallyQualifiedFormat), kind, insertText, isSnippet);
}

sealed record Completion(string Label, string Detail, string Kind, string InsertText, bool IsSnippet);
