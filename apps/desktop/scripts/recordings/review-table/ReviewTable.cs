using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Web.Script.Serialization;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Data;
using System.Windows.Markup;
using System.Windows.Media;

public sealed class EvidenceLink
{
    public string Label { get; set; }
    public string File { get; set; }
}

public sealed class ReviewCase
{
    public string Status { get; set; }
    public string StatusLabel { get; set; }
    public string Id { get; set; }
    public string Title { get; set; }
    public string Result { get; set; }
    public List<EvidenceLink> Clips { get; set; }
    public List<EvidenceLink> Evidence { get; set; }
}

internal sealed class ReviewReport
{
    public string Locale { get; set; }
    public Dictionary<string, string> Labels { get; set; }
    public Dictionary<string, string> StatusLabels { get; set; }
    public ReviewCase[] Cases { get; set; }
}

internal static class ReviewTable
{
    private static readonly string[] StatusOrder = { "Issue", "No issue", "Pending", "Not applicable" };

    [STAThread]
    private static void Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
        ReviewReport report = null;
        try
        {
            report = ReadReport();
            app.Run(CreateWindow(report));
        }
        catch (Exception error)
        {
            string title = report == null ? "Could not open the QA table" : report.Labels["tableError"];
            MessageBox.Show(error.Message, title, MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static ReviewReport ReadReport()
    {
        using (Stream stream = typeof(ReviewTable).Assembly.GetManifestResourceStream("qa-report"))
        using (var reader = new StreamReader(stream))
        {
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            return json.Deserialize<ReviewReport>(reader.ReadToEnd());
        }
    }

    private static Window CreateWindow(ReviewReport report)
    {
        var labels = report.Labels;
        var window = new Window
        {
            Title = labels["windowTitle"],
            Language = XmlLanguage.GetLanguage(report.Locale),
            Width = Math.Min(1400, SystemParameters.WorkArea.Width - 32),
            Height = Math.Min(880, SystemParameters.WorkArea.Height - 36),
            MinWidth = 720,
            MinHeight = 420,
            WindowStartupLocation = WindowStartupLocation.CenterScreen,
            Background = ColorBrush("#F1F5F9"),
            FontFamily = new FontFamily("Segoe UI"),
            FontSize = 13
        };
        var layout = new DockPanel { Margin = new Thickness(16, 12, 16, 14) };
        window.Content = layout;
        var toolbar = new StackPanel
        {
            Orientation = Orientation.Horizontal,
            Margin = new Thickness(0, 0, 0, 10)
        };
        DockPanel.SetDock(toolbar, Dock.Top);
        layout.Children.Add(toolbar);

        var status = new ComboBox { Width = 124, Height = 30, SelectedValuePath = "Tag" };
        status.Items.Add(new ComboBoxItem { Content = labels["allStatuses"] });
        foreach (string value in StatusOrder)
            status.Items.Add(new ComboBoxItem { Content = report.StatusLabels[value], Tag = value });
        status.SelectedIndex = 0;
        var search = new TextBox
        {
            Width = 240,
            Height = 30,
            VerticalContentAlignment = VerticalAlignment.Center,
            Padding = new Thickness(6, 0, 6, 0)
        };
        AutomationProperties.SetName(status, labels["status"]);
        AutomationProperties.SetName(search, labels["search"]);
        toolbar.Children.Add(Label(labels["status"], 0));
        toolbar.Children.Add(status);
        toolbar.Children.Add(Label(labels["search"], 18));
        toolbar.Children.Add(search);
        var count = Label(string.Empty, 14);
        toolbar.Children.Add(count);

        var grid = new DataGrid
        {
            AutoGenerateColumns = false,
            CanUserAddRows = false,
            IsReadOnly = true,
            CanUserResizeRows = false,
            HeadersVisibility = DataGridHeadersVisibility.Column,
            GridLinesVisibility = DataGridGridLinesVisibility.Horizontal,
            HorizontalGridLinesBrush = ColorBrush("#DCE4EE"),
            Background = Brushes.White,
            AlternatingRowBackground = ColorBrush("#F7F9FC"),
            AlternationCount = 2,
            BorderBrush = ColorBrush("#CBD5E1"),
            BorderThickness = new Thickness(1),
            SelectionMode = DataGridSelectionMode.Single
        };
        var statusColumn = TextColumn(labels["status"], "StatusLabel", 114, true);
        statusColumn.SortMemberPath = "Status";
        grid.Columns.Add(statusColumn);
        grid.Columns.Add(TextColumn(labels["caseId"], "Id", 74));
        grid.Columns.Add(TextColumn(labels["caseTitle"], "Title", 195));
        var outcome = TextColumn(labels["result"], "Result", 380);
        outcome.Width = new DataGridLength(1, DataGridLengthUnitType.Star);
        outcome.MinWidth = 255;
        grid.Columns.Add(outcome);
        RoutedEventHandler openEvidence = (sender, args) => OpenEvidence((Button)sender, labels);
        grid.Columns.Add(LinksColumn(labels["recordings"], "Clips", 228, labels["openRecording"], openEvidence));
        grid.Columns.Add(LinksColumn(labels["evidence"], "Evidence", 108, labels["openEvidence"], openEvidence));
        layout.Children.Add(grid);

        foreach (var item in report.Cases)
            item.StatusLabel = report.StatusLabels[item.Status];
        var ordered = report.Cases.OrderBy(item => Array.IndexOf(StatusOrder, item.Status)).ToList();
        var view = new ListCollectionView(ordered);
        grid.ItemsSource = view;
        view.Filter = entry =>
        {
            var item = (ReviewCase)entry;
            string query = search.Text.Trim();
            string selectedStatus = (string)status.SelectedValue;
            return (selectedStatus == null || item.Status == selectedStatus)
                && (Contains(item.Id, query) || Contains(item.Title, query) || Contains(item.Result, query));
        };
        Action refresh = () =>
        {
            view.Refresh();
            count.Text = string.Format(labels["caseCount"], view.Count, report.Cases.Length);
        };
        status.SelectionChanged += (sender, args) => refresh();
        search.TextChanged += (sender, args) => refresh();
        refresh();
        return window;
    }

    private static TextBlock Label(string text, double left)
    {
        return new TextBlock
        {
            Text = text,
            Margin = new Thickness(left, 0, 7, 0),
            Foreground = ColorBrush("#334155"),
            VerticalAlignment = VerticalAlignment.Center
        };
    }

    private static bool Contains(string value, string query)
    {
        return value.IndexOf(query, StringComparison.CurrentCultureIgnoreCase) >= 0;
    }

    private static DataGridTextColumn TextColumn(string header, string property, double width, bool badge = false)
    {
        var style = new Style(typeof(TextBlock));
        style.Setters.Add(new Setter(TextBlock.TextWrappingProperty, TextWrapping.Wrap));
        style.Setters.Add(new Setter(TextBlock.VerticalAlignmentProperty, VerticalAlignment.Center));
        style.Setters.Add(new Setter(TextBlock.MarginProperty, new Thickness(8, 7, 8, 7)));
        if (badge)
        {
            style.Setters.Add(new Setter(TextBlock.PaddingProperty, new Thickness(5, 3, 5, 3)));
            style.Setters.Add(new Setter(TextBlock.FontWeightProperty, FontWeights.SemiBold));
            AddStatusColor(style, "Issue", "#9F1239", "#FFE4E6");
            AddStatusColor(style, "No issue", "#166534", "#DCFCE7");
            AddStatusColor(style, "Pending", "#854D0E", "#FEF3C7");
            AddStatusColor(style, "Not applicable", "#475569", "#E2E8F0");
        }
        return new DataGridTextColumn
        {
            Header = header,
            Binding = new Binding(property),
            ElementStyle = style,
            Width = width,
            MinWidth = badge ? 75 : 54
        };
    }

    private static void AddStatusColor(Style style, string status, string ink, string surface)
    {
        var trigger = new DataTrigger { Binding = new Binding("Status"), Value = status };
        trigger.Setters.Add(new Setter(TextBlock.ForegroundProperty, ColorBrush(ink)));
        trigger.Setters.Add(new Setter(TextBlock.BackgroundProperty, ColorBrush(surface)));
        style.Triggers.Add(trigger);
    }

    private static DataGridTemplateColumn LinksColumn(string header, string property, double width, string hint, RoutedEventHandler openEvidence)
    {
        var button = new FrameworkElementFactory(typeof(Button));
        button.SetBinding(AutomationProperties.NameProperty, new Binding("Label"));
        button.SetBinding(FrameworkElement.TagProperty, new Binding("File"));
        button.SetValue(FrameworkElement.MarginProperty, new Thickness(2, 2, 4, 2));
        button.SetValue(Control.PaddingProperty, new Thickness(6, 3, 6, 3));
        button.SetValue(Control.ForegroundProperty, ColorBrush("#07509A"));
        button.SetValue(Control.BackgroundProperty, ColorBrush("#E2EEFC"));
        button.SetValue(Control.BorderBrushProperty, ColorBrush("#B3C7DF"));
        button.SetValue(Control.HorizontalContentAlignmentProperty, HorizontalAlignment.Left);
        button.SetValue(FrameworkElement.ToolTipProperty, hint);
        button.AddHandler(Button.ClickEvent, openEvidence);
        var caption = new FrameworkElementFactory(typeof(TextBlock));
        caption.SetBinding(TextBlock.TextProperty, new Binding("Label"));
        caption.SetValue(TextBlock.TextWrappingProperty, TextWrapping.Wrap);
        button.AppendChild(caption);

        var links = new FrameworkElementFactory(typeof(ItemsControl));
        links.SetBinding(ItemsControl.ItemsSourceProperty, new Binding(property));
        links.SetValue(FrameworkElement.MarginProperty, new Thickness(4, 3, 3, 3));
        links.SetValue(FrameworkElement.VerticalAlignmentProperty, VerticalAlignment.Center);
        links.SetValue(ItemsControl.ItemTemplateProperty, new DataTemplate { VisualTree = button });
        return new DataGridTemplateColumn
        {
            Header = header,
            CellTemplate = new DataTemplate { VisualTree = links },
            Width = width,
            MinWidth = 100,
            CanUserSort = false
        };
    }

    private static void OpenEvidence(Button button, Dictionary<string, string> labels)
    {
        try
        {
            string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, (string)button.Tag);
            if (!File.Exists(path))
                throw new FileNotFoundException(labels["missingFile"], path);
            Process.Start(new ProcessStartInfo { FileName = path, Verb = "open", UseShellExecute = true });
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, labels["fileError"], MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static Brush ColorBrush(string hex)
    {
        return (Brush)new BrushConverter().ConvertFromString(hex);
    }
}
