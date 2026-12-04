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
using System.Windows.Media;

public sealed class EvidenceLink
{
    public string Label { get; set; }
    public string File { get; set; }
}

public sealed class ReviewCase
{
    public string Status { get; set; }
    public string Id { get; set; }
    public string Title { get; set; }
    public string Result { get; set; }
    public List<EvidenceLink> Clips { get; set; }
    public List<EvidenceLink> Evidence { get; set; }
}

internal static class ReviewTable
{
    [STAThread]
    private static void Main()
    {
        var app = new Application { ShutdownMode = ShutdownMode.OnMainWindowClose };
        try
        {
            app.Run(CreateWindow(ReadCases()));
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Could not open the QA table", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static ReviewCase[] ReadCases()
    {
        using (Stream stream = typeof(ReviewTable).Assembly.GetManifestResourceStream("qa-cases"))
        using (var reader = new StreamReader(stream))
        {
            var json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
            return json.Deserialize<ReviewCase[]>(reader.ReadToEnd());
        }
    }

    private static Window CreateWindow(ReviewCase[] cases)
    {
        var window = new Window
        {
            Title = "Windows Electron QA Review",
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

        string[] filters = { "All", "Issue", "No issue", "Pending", "Not applicable" };
        var status = new ComboBox { Width = 124, Height = 30, ItemsSource = filters, SelectedIndex = 0 };
        var search = new TextBox
        {
            Width = 240,
            Height = 30,
            VerticalContentAlignment = VerticalAlignment.Center,
            Padding = new Thickness(6, 0, 6, 0)
        };
        toolbar.Children.Add(Label("Status", 0));
        toolbar.Children.Add(status);
        toolbar.Children.Add(Label("Search", 18));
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
        grid.Columns.Add(TextColumn("Status", "Status", 114, true));
        grid.Columns.Add(TextColumn("Case ID", "Id", 74));
        grid.Columns.Add(TextColumn("Test case", "Title", 195));
        var outcome = TextColumn("Observed result", "Result", 380);
        outcome.Width = new DataGridLength(1, DataGridLengthUnitType.Star);
        outcome.MinWidth = 255;
        grid.Columns.Add(outcome);
        grid.Columns.Add(LinksColumn("Recordings", "Clips", 228, "Open in the Windows default video player"));
        grid.Columns.Add(LinksColumn("Evidence", "Evidence", 108, "Open evidence file"));
        layout.Children.Add(grid);

        var ordered = cases.OrderBy(item => Array.IndexOf(filters, item.Status)).ToList();
        var view = new ListCollectionView(ordered);
        grid.ItemsSource = view;
        view.Filter = entry =>
        {
            var item = (ReviewCase)entry;
            string query = search.Text.Trim();
            return (status.SelectedIndex <= 0 || item.Status == (string)status.SelectedItem)
                && (Contains(item.Id, query) || Contains(item.Title, query) || Contains(item.Result, query));
        };
        Action refresh = () =>
        {
            view.Refresh();
            count.Text = string.Format("{0} of {1} cases", view.Count, cases.Length);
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

    private static DataGridTemplateColumn LinksColumn(string header, string property, double width, string hint)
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
        button.AddHandler(Button.ClickEvent, new RoutedEventHandler(OpenEvidence));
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

    private static void OpenEvidence(object sender, RoutedEventArgs args)
    {
        try
        {
            string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, (string)((Button)sender).Tag);
            if (!File.Exists(path))
                throw new FileNotFoundException("File missing. Keep the table beside its recordings and evidence.", path);
            Process.Start(new ProcessStartInfo { FileName = path, Verb = "open", UseShellExecute = true });
        }
        catch (Exception error)
        {
            MessageBox.Show(error.Message, "Could not open the file", MessageBoxButton.OK, MessageBoxImage.Error);
        }
    }

    private static Brush ColorBrush(string hex)
    {
        return (Brush)new BrushConverter().ConvertFromString(hex);
    }
}
