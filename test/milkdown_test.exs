defmodule Bonfire.Editor.MilkdownTest do
  use ExUnit.Case, async: true
  require Phoenix.LiveViewTest

  test "disables mentions for either representation of a message composer" do
    for type <- [:message, "message"] do
      {:ok, document} = render_editor(%{create_object_type: type}) |> Floki.parse_document()

      assert Floki.attribute(document, "#editor_milkdown_container", "data-disable-mentions") == [
               "true"
             ]
    end
  end

  test "an article composer spaces its paragraphs like a published article" do
    for type <- [:article, "article"] do
      {:ok, document} = render_editor(%{create_object_type: type}) |> Floki.parse_document()

      assert Floki.attribute(document, "#editor_milkdown_container", "data-object-type") == [
               "article"
             ]

      [class] = Floki.attribute(document, "#editor_milkdown_container", "class")
      assert class =~ "data-[object-type=article]:[&_.milkdown-editor_p:not(li_p)]:!my-[1.25em]"
    end
  end

  test "other composers keep the compact post paragraph spacing" do
    for type <- [nil, :post, "post", :message] do
      {:ok, document} = render_editor(%{create_object_type: type}) |> Floki.parse_document()

      assert Floki.attribute(document, "#editor_milkdown_container", "data-object-type") == []
    end
  end

  defp render_editor(opts) do
    Phoenix.LiveViewTest.render_component(&Bonfire.Editor.Milkdown.render/1, %{
      __context__: %{},
      smart_input_opts: opts,
      showing_within: :page,
      field_name: "body"
    })
  end
end
