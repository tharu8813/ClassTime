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
        var eventItems = EventCompletions(model, syntaxRoot, source, offset, prefix);
        if (eventItems is not null)
        {
            Console.WriteLine(JsonSerializer.Serialize(new { id = requestId, items = eventItems }, jsonOptions));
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

// Recognize only a real event subscription with an empty or simple identifier RHS.
static Completion[]? EventCompletions(SemanticModel model, SyntaxNode root, string source, int offset, string prefix)
{
    var start = offset - prefix.Length;
    if (start < 0 || !source.AsSpan(start, prefix.Length).SequenceEqual(prefix.AsSpan())) return null;
    var opEnd = start;
    while (opEnd > 0 && source[opEnd - 1] is ' ' or '\t') opEnd--;
    if (opEnd < 2 || source[opEnd - 2] != '+' || source[opEnd - 1] != '=') return null;
    var token = root.FindToken(opEnd - 1);
    if (token.Parent is not AssignmentExpressionSyntax assignment || !assignment.IsKind(SyntaxKind.AddAssignmentExpression)
        || assignment.OperatorToken != token || assignment.Parent is not ExpressionStatementSyntax statement
        || model.GetSymbolInfo(assignment.Left).Symbol is not IEventSymbol evt
        || evt.Type is not INamedTypeSymbol { DelegateInvokeMethod: { } invoke }) return null;
    var end = offset;
    if (!assignment.Right.IsMissing)
    {
        if (assignment.Right is not IdentifierNameSyntax identifier || identifier.SpanStart != start
            || identifier.Span.End < offset) return null;
        end = identifier.Span.End;
    }
    else if (prefix.Length != 0) return null;
    var type = assignment.Ancestors().OfType<TypeDeclarationSyntax>().FirstOrDefault();
    if (type is null || type is InterfaceDeclarationSyntax || type.CloseBraceToken.IsMissing
        || model.GetDeclaredSymbol(type) is not INamedTypeSymbol containingType
        || invoke.ReturnType.TypeKind == TypeKind.Error || invoke.Parameters.Any(p => p.Type.TypeKind == TypeKind.Error)) return [];
    var insertAt = type.CloseBraceToken.SpanStart;
    if (insertAt <= end) return [];
    var semicolon = statement.SemicolonToken.IsMissing ? ";" : "";
    var staticContext = false;
    for (var enclosing = model.GetEnclosingSymbol(offset); enclosing is not null && enclosing is not INamedTypeSymbol;
        enclosing = enclosing.ContainingSymbol)
        staticContext |= enclosing.IsStatic;
    var visible = model.LookupSymbols(offset);
    var names = new HashSet<string>(visible.Select(s => s.Name).Concat(containingType.GetMembers().Select(s => s.Name)), StringComparer.Ordinal);
    var receiver = assignment.Left is MemberAccessExpressionSyntax member ? member.Expression switch
    {
        IdentifierNameSyntax id => id.Identifier.ValueText,
        MemberAccessExpressionSyntax ma => ma.Name.Identifier.ValueText,
        _ => containingType.Name
    } : containingType.Name;
    var baseName = receiver + "_" + evt.Name;
    if (!SyntaxFacts.IsValidIdentifier(baseName)) baseName = "Handle_" + evt.Name;
    if (!SyntaxFacts.IsValidIdentifier(baseName)) return [];
    var name = baseName;
    for (var n = 1; names.Contains(name); n++) name = baseName + "_" + n;
    var items = new List<Completion>();
    if (name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase))
    {
        var display = SymbolDisplayFormat.MinimallyQualifiedFormat.WithMiscellaneousOptions(
            SymbolDisplayMiscellaneousOptions.UseSpecialTypes | SymbolDisplayMiscellaneousOptions.EscapeKeywordIdentifiers);
        string TypeName(ITypeSymbol symbol) => symbol.ToMinimalDisplayString(model, insertAt, display);
        var parameters = string.Join(", ", invoke.Parameters.Select(p =>
            RefModifier(p.RefKind) + TypeName(p.Type) + " " + EscapeIdentifier(p.Name)));
        var returnModifier = invoke.ReturnsByRefReadonly ? "ref readonly " : invoke.ReturnsByRef ? "ref " : "";
        var signature = "private " + (staticContext ? "static " : "") + returnModifier
            + TypeName(invoke.ReturnType) + " " + name + "(" + parameters + ")";
        var body = !invoke.ReturnsVoid || invoke.Parameters.Any(p => p.RefKind == RefKind.Out)
            ? "throw new global::System.NotImplementedException();" : "";
        items.Add(new Completion(name, "새 이벤트 핸들러 생성", "Method", name + semicolon, false,
            new EventEdit(start, end, insertAt, type.SpanStart, signature, body)));
    }
    foreach (var method in visible.OfType<IMethodSymbol>()
        .Where(m => m.MethodKind == MethodKind.Ordinary && !m.IsGenericMethod && (!staticContext || m.IsStatic)
            && m.Name.StartsWith(prefix, StringComparison.OrdinalIgnoreCase)
            && CompatibleHandler(model.Compilation, invoke, m))
        .GroupBy(m => m.Name, StringComparer.Ordinal).Select(g => g.First()).Take(100))
    {
        var methodName = EscapeIdentifier(method.Name);
        items.Add(new Completion(methodName, "기존 이벤트 핸들러 연결", "Method", methodName + semicolon, false,
            new EventEdit(start, end, null, null, null, null)));
    }
    return items.ToArray();
}

static string EscapeIdentifier(string name) => SyntaxFacts.GetKeywordKind(name) != SyntaxKind.None
    || SyntaxFacts.GetContextualKeywordKind(name) != SyntaxKind.None ? "@" + name : name;

static string RefModifier(RefKind kind) => kind switch
{
    RefKind.Ref => "ref ", RefKind.Out => "out ", RefKind.In => "in ",
    _ => kind.ToString() == "RefReadOnlyParameter" ? "ref readonly " : ""
};

static bool CompatibleHandler(Compilation compilation, IMethodSymbol invoke, IMethodSymbol method)
{
    if (invoke.Parameters.Length != method.Parameters.Length || invoke.ReturnsVoid != method.ReturnsVoid
        || invoke.ReturnsByRef != method.ReturnsByRef || invoke.ReturnsByRefReadonly != method.ReturnsByRefReadonly) return false;
    bool Convertible(ITypeSymbol from, ITypeSymbol to, bool byRef)
    {
        if (SymbolEqualityComparer.Default.Equals(from, to)) return true;
        if (byRef || compilation is not CSharpCompilation csharp) return false;
        var conversion = csharp.ClassifyConversion(from, to);
        return conversion.IsImplicit && conversion.IsReference;
    }
    if (!invoke.ReturnsVoid && !Convertible(method.ReturnType, invoke.ReturnType, invoke.ReturnsByRef || invoke.ReturnsByRefReadonly)) return false;
    return invoke.Parameters.Zip(method.Parameters).All(pair => pair.First.RefKind == pair.Second.RefKind
        && Convertible(pair.First.Type, pair.Second.Type, pair.First.RefKind != RefKind.None));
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

sealed record Completion(string Label, string Detail, string Kind, string InsertText, bool IsSnippet, EventEdit? EventEdit = null);
sealed record EventEdit(int Start, int End, int? InsertAt, int? TypeStart, string? Signature, string? Body);
