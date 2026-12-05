using System.Runtime.InteropServices;
using System.Text.Json;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.CodeAnalysis.CSharp.Syntax;

// Node sends and receives UTF-8 JSON, including Korean identifiers and source text.
Console.InputEncoding = new System.Text.UTF8Encoding(false);
Console.OutputEncoding = new System.Text.UTF8Encoding(false);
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
        var references = root.TryGetProperty("useRuntimeReferences", out var useRuntime) && !useRuntime.GetBoolean()
            ? new List<PortableExecutableReference>() : runtimeReferences.ToList();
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
        var trees = new List<SyntaxTree> { tree, implicitUsings };
        if (root.TryGetProperty("sources", out var sources))
            foreach (var other in sources.EnumerateArray())
                trees.Add(CSharpSyntaxTree.ParseText(other.GetString() ?? "", options));
        var compilation = CSharpCompilation.Create("ClassTimeCompletion", trees, references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true));
        var model = compilation.GetSemanticModel(tree, ignoreAccessibility: false);
        var syntaxRoot = tree.GetRoot();
        if (root.TryGetProperty("operation", out var operation) && operation.GetString() == "definition")
        {
            var definition = FindDefinition(model, syntaxRoot, offset, trees, implicitUsings);
            Console.WriteLine(JsonSerializer.Serialize(new { id = requestId, definition }, jsonOptions));
            continue;
        }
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

static object? FindDefinition(SemanticModel model, SyntaxNode root, int offset, List<SyntaxTree> trees, SyntaxTree implicitUsings)
{
    var token = root.FindToken(offset);
    if (!token.IsKind(SyntaxKind.IdentifierToken) && offset > 0)
    {
        token = root.FindToken(offset - 1);
        if (token.Span.End != offset) return null;
    }
    if (!token.IsKind(SyntaxKind.IdentifierToken) || offset < token.SpanStart || offset > token.Span.End
        || token.Parent is not SimpleNameSyntax name) return null;
    var symbol = model.GetSymbolInfo(name).Symbol;
    if (symbol is IMethodSymbol { ReducedFrom: { } original }) symbol = original;
    if (symbol is null || symbol is INamespaceSymbol || symbol is ITypeSymbol { TypeKind: TypeKind.Error }) return null;
    if (symbol is IMethodSymbol { PartialImplementationPart: { } implementation }) symbol = implementation;
    symbol = symbol.OriginalDefinition;
    foreach (var location in symbol.Locations.Where(location => location.IsInSource && location.SourceTree != implicitUsings))
    {
        var index = trees.IndexOf(location.SourceTree!);
        if (index < 0) continue;
        var span = location.GetLineSpan().Span;
        return new { sourceIndex = index == 0 ? 0 : index - 1,
            range = new { startLineNumber = span.Start.Line + 1, startColumn = span.Start.Character + 1,
                endLineNumber = span.End.Line + 1, endColumn = span.End.Character + 1 } };
    }
    if (symbol.ContainingAssembly is null
        || SymbolEqualityComparer.Default.Equals(symbol.ContainingAssembly, model.Compilation.Assembly)) return null;
    var type = symbol as INamedTypeSymbol ?? symbol.ContainingType;
    if (type is null) return null;
    type = type.OriginalDefinition;
    var format = new SymbolDisplayFormat(
        typeQualificationStyle: SymbolDisplayTypeQualificationStyle.NameAndContainingTypesAndNamespaces,
        genericsOptions: SymbolDisplayGenericsOptions.IncludeTypeParameters,
        memberOptions: SymbolDisplayMemberOptions.IncludeAccessibility | SymbolDisplayMemberOptions.IncludeModifiers
            | SymbolDisplayMemberOptions.IncludeType | SymbolDisplayMemberOptions.IncludeParameters | SymbolDisplayMemberOptions.IncludeExplicitInterface,
        parameterOptions: SymbolDisplayParameterOptions.IncludeType | SymbolDisplayParameterOptions.IncludeName
            | SymbolDisplayParameterOptions.IncludeParamsRefOut | SymbolDisplayParameterOptions.IncludeDefaultValue,
        kindOptions: SymbolDisplayKindOptions.IncludeTypeKeyword,
        miscellaneousOptions: SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
    var lines = new List<string> {
        $"// 어셈블리: {type.ContainingAssembly.Identity.Name}",
        "// 컴파일된 참조의 선언",
        "",
        type.ToDisplayString(format),
        "{"
    };
    var targetLine = 4;
    var members = type.GetMembers()
        .Where(member => !member.IsImplicitlyDeclared
            && member.DeclaredAccessibility is Accessibility.Public or Accessibility.Protected or Accessibility.ProtectedOrInternal
            && member is not IMethodSymbol { AssociatedSymbol: not null })
        .Take(250)
        .ToList();
    if (!SymbolEqualityComparer.Default.Equals(type, symbol)
        && !members.Any(member => SymbolEqualityComparer.Default.Equals(member, symbol))) members.Add(symbol);
    foreach (var member in members)
    {
        if (SymbolEqualityComparer.Default.Equals(member, symbol)) targetLine = lines.Count + 1;
        lines.Add("    " + member.ToDisplayString(format) + ";");
    }
    lines.Add("}");
    return new {
        id = type.ContainingAssembly.Identity + ":" + type.ToDisplayString(),
        name = type.Name + ".cs",
        content = string.Join('\n', lines),
        range = new { startLineNumber = targetLine, endLineNumber = targetLine,
            startColumn = targetLine == 4 ? 1 : 5, endColumn = lines[targetLine - 1].Length + 1 }
    };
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
